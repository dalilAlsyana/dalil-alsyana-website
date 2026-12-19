// Vercel Serverless Function — Sales Website Self-Booking (dalil-alsyana.online)
// Parallelized for fast confirmation (~1-2s):
//   1) Saves booking to Supabase `appointments` + reads `shop_config` IN PARALLEL
//   2) Sends WhatsApp alerts to Owner (AR), Tech(s) (EN), Customer (AR) IN PARALLEL
// Sends directly via Meta Cloud API if WHATSAPP_TOKEN is set, otherwise relays
// automatically through the POS app endpoint (daleel-pos.vercel.app/api/send-whatsapp).

const POS_WA_RELAY_URL = process.env.POS_WA_RELAY_URL || 'https://daleel-pos.vercel.app/api/send-whatsapp';
const DEFAULT_MAX_DAILY_APPOINTMENTS = Math.max(1, Number(process.env.MAX_DAILY_APPOINTMENTS || 4));
const SAME_DAY_CUTOFF_HOUR = 20; // 8:00 PM Asia/Riyadh

function getRiyadhNowParts() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false
  }).formatToParts(new Date());
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const dateStr = `${map.year}-${map.month}-${map.day}`;
  const hourNum = Number(map.hour || 0) % 24;
  return { dateStr, hourNum };
}

function isSameDayClosedRiyadh(aptDate) {
  const { dateStr, hourNum } = getRiyadhNowParts();
  return aptDate === dateStr && hourNum >= SAME_DAY_CUTOFF_HOUR;
}

async function getDailyAppointmentCount(sbUrl, sbKey, aptDate) {
  if (!sbUrl || !sbKey || !aptDate) return null;
  try {
    const r = await fetchWithTimeout(
      `${sbUrl}/rest/v1/appointments?apt_date=eq.${encodeURIComponent(aptDate)}&status=neq.cancelled&select=id`,
      { headers: { apikey: sbKey, Authorization: `Bearer ${sbKey}` } },
      5500
    );
    if (!r.ok) return null;
    const rows = await r.json().catch(() => null);
    return Array.isArray(rows) ? rows.length : null;
  } catch (err) {
    console.error('Supabase daily count failed:', err);
    return null;
  }
}

function normalizeSaudiPhone(raw) {
  let p = String(raw || '').replace(/\D/g, '');
  if (p.startsWith('00966')) p = p.slice(2);
  if (p.startsWith('05') && p.length === 10) return '966' + p.slice(1);
  if (p.startsWith('5') && p.length === 9) return '966' + p;
  if (p.startsWith('9665') && p.length === 12) return p;
  return p.length >= 10 ? p : '';
}

function localSaudiPhone(raw) {
  const n = normalizeSaudiPhone(raw);
  return n.startsWith('9665') && n.length === 12 ? '0' + n.slice(3) : String(raw || '').trim();
}

function parsePhoneList(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map(normalizeSaudiPhone).filter(Boolean);
  return String(val)
    .split(/[,;\s]+/)
    .map(normalizeSaudiPhone)
    .filter(Boolean);
}

function fetchWithTimeout(url, options = {}, ms = 6500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
}

async function sendWaText(role, toPhone, bodyText, waToken, phoneNumberId) {
  try {
    if (waToken && phoneNumberId) {
      const res = await fetchWithTimeout(`https://graph.facebook.com/v22.0/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${waToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: toPhone,
          type: 'text',
          text: { body: bodyText }
        })
      });
      const data = await res.json().catch(() => ({}));
      const errCode = data?.error?.code || null;
      const errMsg = data?.error?.message || null;
      return { role, to: toPhone, ok: res.ok, mode: 'direct_meta', errCode, errMsg };
    }

    const relayRes = await fetchWithTimeout(POS_WA_RELAY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerPhone: toPhone,
        directText: bodyText
      })
    });
    const relayData = await relayRes.json().catch(() => ({}));
    const ok = relayRes.ok && relayData?.ok !== false;
    const errCode = relayData?.error?.code || relayData?.code || null;
    const errMsg = ok ? null : (relayData?.error?.message || relayData?.error || `HTTP ${relayRes.status}`);
    return { role, to: toPhone, ok, mode: 'pos_relay', errCode, errMsg };
  } catch (err) {
    return { role, to: toPhone, ok: false, mode: 'exception', errCode: null, errMsg: String(err?.message || err) };
  }
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method === 'OPTIONS') {
    return res.status(200).json({ ok: true });
  }
  const sbUrlEnv = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const sbKeyEnv = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_KEY || '';

  if (req.method === 'GET') {
    const checkDate = String((req.query && req.query.checkDate) || '').trim().slice(0, 20);
    if (!checkDate) {
      return res.status(200).json({ ok: true, maxDaily: DEFAULT_MAX_DAILY_APPOINTMENTS });
    }
    const bookedCount = await getDailyAppointmentCount(sbUrlEnv, sbKeyEnv, checkDate);
    if (bookedCount === null) {
      const closedForDay = isSameDayClosedRiyadh(checkDate);
      return res.status(200).json({ ok: true, date: checkDate, maxDaily: DEFAULT_MAX_DAILY_APPOINTMENTS, closedForDay, available: !closedForDay, remaining: null });
    }
    const closedForDay = isSameDayClosedRiyadh(checkDate);
    const remaining = Math.max(0, DEFAULT_MAX_DAILY_APPOINTMENTS - bookedCount);
    return res.status(200).json({
      ok: true,
      date: checkDate,
      maxDaily: DEFAULT_MAX_DAILY_APPOINTMENTS,
      bookedCount,
      remaining,
      closedForDay,
      full: bookedCount >= DEFAULT_MAX_DAILY_APPOINTMENTS,
      available: !closedForDay && bookedCount < DEFAULT_MAX_DAILY_APPOINTMENTS
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  try {
    const body = req.body || {};
    const name = String(body.name || '').trim().slice(0, 100);
    const phoneNorm = normalizeSaudiPhone(body.phone);
    const phoneLocal = localSaudiPhone(body.phone);
    const city = String(body.city || 'أبها').trim().slice(0, 50);
    const district = String(body.district || '').trim().slice(0, 80);
    const service = String(body.service || '').trim().slice(0, 120);
    const aptDate = String(body.aptDate || '').trim().slice(0, 20);
    const aptTime = String(body.aptTime || 'حسب التنسيق').trim().slice(0, 60);
    const notes = String(body.note || '').trim().slice(0, 400);

    if (!name || !phoneNorm || !service || !aptDate) {
      return res.status(400).json({
        ok: false,
        error: 'يرجى تعبئة الاسم ورقم الجوال ونوع الخدمة والتاريخ.'
      });
    }

    const bookingId = 'WEB-' + Date.now().toString(36).toUpperCase().slice(-6);
    const locationText = district ? `${city} - ${district}` : city;
    const fullNoteAr = [
      `العميل: ${name}`,
      `الموقع: ${locationText}`,
      notes ? `ملاحظات: ${notes}` : '',
      `المصدر: موقع المبيعات (${bookingId})`
    ].filter(Boolean).join(' | ');

    const sbUrl = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
    const sbKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_KEY || '';
    const waToken = process.env.WHATSAPP_TOKEN || process.env.WA_ACCESS_TOKEN || '';
    const phoneNumberId = process.env.PHONE_NUMBER_ID || process.env.WA_PHONE_NUMBER_ID || '';

    let saved = false;
    let ownerPhones = parsePhoneList(process.env.OWNER_PHONES || process.env.OWNER_PHONE);
    let techPhones = parsePhoneList(process.env.TECH_PHONES || process.env.TECH_PHONE);

    // 0) Close same-day booking after 8:00 PM Saudi time (Asia/Riyadh)
    if (isSameDayClosedRiyadh(aptDate)) {
      return res.status(400).json({
        ok: false,
        closedForDay: true,
        error: 'انتهى وقت حجز مواعيد اليوم (بعد الساعة 8 مساءً) — يرجى اختيار تاريخ الغد أو يوم آخر.'
      });
    }

    // 1) Enforce daily appointment cap (default: 4 non-cancelled appointments per day) BEFORE inserting
    if (sbUrl && sbKey) {
      const existingCount = await getDailyAppointmentCount(sbUrl, sbKey, aptDate);
      if (existingCount !== null && existingCount >= DEFAULT_MAX_DAILY_APPOINTMENTS) {
        return res.status(409).json({
          ok: false,
          full: true,
          maxDaily: DEFAULT_MAX_DAILY_APPOINTMENTS,
          bookedCount: existingCount,
          error: 'اكتملت مواعيد هذا اليوم — يرجى اختيار يوم آخر أو التواصل معنا عبر واتساب للحالات العاجلة: 0559023342.'
        });
      }
    }

    // 2) Run Supabase INSERT + config SELECT in PARALLEL
    if (sbUrl && sbKey) {
      const sbHeaders = {
        apikey: sbKey,
        Authorization: `Bearer ${sbKey}`,
        'Content-Type': 'application/json'
      };

      const insertPromise = fetchWithTimeout(`${sbUrl}/rest/v1/appointments`, {
        method: 'POST',
        headers: { ...sbHeaders, Prefer: 'return=minimal' },
        body: JSON.stringify({
          id: bookingId,
          phone: phoneLocal,
          apt_date: aptDate,
          apt_time: aptTime,
          service,
          note: fullNoteAr,
          status: 'pending',
          tech_name: ''
        })
      }, 6000).then(r => r.ok).catch(err => {
        console.error('Supabase insert failed:', err);
        return false;
      });

      const cfgPromise = (ownerPhones.length === 0 || techPhones.length === 0)
        ? fetchWithTimeout(`${sbUrl}/rest/v1/shop_config?id=eq.main&select=settings,technicians`, {
            headers: sbHeaders
          }, 6000)
            .then(async r => (r.ok ? r.json() : null))
            .catch(err => {
              console.error('Supabase config fetch failed:', err);
              return null;
            })
        : Promise.resolve(null);

      const [insOk, cfgRows] = await Promise.all([insertPromise, cfgPromise]);
      saved = insOk;

      const row = Array.isArray(cfgRows) ? cfgRows[0] : null;
      if (row) {
        if (ownerPhones.length === 0) {
          const s = row.settings || {};
          const fromCfg = parsePhoneList(s.ownerPhones);
          if (fromCfg.length > 0) ownerPhones = fromCfg;
          else if (s.ownerAlertPhone) ownerPhones = parsePhoneList(s.ownerAlertPhone);
        }
        if (techPhones.length === 0 && Array.isArray(row.technicians)) {
          techPhones = row.technicians
            .filter(t => t && t.active !== false && !t.isOwner && t.phone)
            .map(t => normalizeSaudiPhone(t.phone))
            .filter(Boolean);
        }
      }
    }

    if (ownerPhones.length === 0) ownerPhones = ['966559023342'];
    ownerPhones = [...new Set(ownerPhones)];
    techPhones = [...new Set(techPhones)];

    // 2) Send Owner (AR), Tech(s) (EN), Customer (AR) WhatsApp alerts IN PARALLEL
    const ownerMsgAr = [
      `📅 حجز موعد جديد من موقع المبيعات`,
      `رقم الحجز: ${bookingId}`,
      `العميل: ${name}`,
      `الجوال: ${phoneLocal}`,
      `الموقع: ${locationText}`,
      `الخدمة: ${service}`,
      `التاريخ: ${aptDate}`,
      notes ? `ملاحظات: ${notes}` : ''
    ].filter(Boolean).join('\n');

    const techMsgEn = [
      `📅 New Job Booking (Website)`,
      `Ref: ${bookingId}`,
      `Customer: ${name}`,
      `Phone: ${phoneLocal}`,
      `Location: ${locationText}`,
      `Service: ${service}`,
      `Date: ${aptDate}`,
      notes ? `Notes: ${notes}` : ''
    ].filter(Boolean).join('\n');

    const customerMsgAr = [
      `أهلاً ${name} 👋`,
      `تم حجز موعدك بنجاح لدى دليل الصيانة ✅`,
      `رقم الحجز: ${bookingId}`,
      `الخدمة: ${service}`,
      `التاريخ: ${aptDate}`,
      `الموقع: ${locationText}`,
      `سيتواصل معك الفني في أقرب وقت لتأكيد الوقت والوصول.`,
      `للاستفسار: 0559023342`
    ].join('\n');

    const tasks = [
      ...ownerPhones.map(op => sendWaText('owner', op, ownerMsgAr, waToken, phoneNumberId)),
      ...techPhones.map(tp => sendWaText('tech', tp, techMsgEn, waToken, phoneNumberId)),
      sendWaText('customer', phoneNorm, customerMsgAr, waToken, phoneNumberId)
    ];

    const settled = await Promise.allSettled(tasks);
    const results = settled.map(s => (s.status === 'fulfilled' ? s.value : { ok: false, errMsg: String(s.reason) }));

    const ownerNotified = results.filter(r => r.role === 'owner' && r.ok).length;
    const techNotified = results.filter(r => r.role === 'tech' && r.ok).length;
    const customerNotified = results.some(r => r.role === 'customer' && r.ok);
    const waErrors = results.filter(r => !r.ok).map(r => ({ role: r.role, errCode: r.errCode, errMsg: r.errMsg }));

    return res.status(200).json({
      ok: true,
      bookingId,
      saved,
      ownerNotified,
      techNotified,
      customerNotified,
      waErrors,
      relayMode: !(waToken && phoneNumberId)
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: 'حدث خطأ أثناء تسجيل الحجز، يرجى المحاولة مرة أخرى أو التواصل عبر واتساب.'
    });
  }
}

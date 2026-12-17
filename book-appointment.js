// Vercel Serverless Function — Sales Website Self-Booking (dalil-alsyana.online)
// Saves booking to Supabase `appointments` table & sends automatic WhatsApp alerts
// to Owner (Arabic) and Technician(s) (English) via Meta WhatsApp Cloud API.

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

async function sendWaText(token, phoneNumberId, toPhone, bodyText) {
  try {
    const res = await fetch(`https://graph.facebook.com/v22.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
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
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method === 'OPTIONS') {
    return res.status(200).json({ ok: true });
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
    const aptTime = String(body.aptTime || '').trim().slice(0, 60);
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

    // 1) Read owner/tech phones from Supabase shop_config & save booking to appointments
    if (sbUrl && sbKey) {
      const sbHeaders = {
        apikey: sbKey,
        Authorization: `Bearer ${sbKey}`,
        'Content-Type': 'application/json'
      };

      // Save into appointments (same table used by POS app)
      try {
        const insRes = await fetch(`${sbUrl}/rest/v1/appointments`, {
          method: 'POST',
          headers: { ...sbHeaders, Prefer: 'return=minimal' },
          body: JSON.stringify({
            id: bookingId,
            phone: phoneLocal,
            apt_date: aptDate,
            apt_time: aptTime || 'غير محدد',
            service,
            note: fullNoteAr,
            status: 'pending',
            tech_name: ''
          })
        });
        saved = insRes.ok;
      } catch (sbErr) {
        console.error('Supabase insert failed:', sbErr);
      }

      // Fetch owner/tech numbers from shop_config if not explicitly overridden by env
      if (ownerPhones.length === 0 || techPhones.length === 0) {
        try {
          const cfgRes = await fetch(`${sbUrl}/rest/v1/shop_config?id=eq.main&select=settings,technicians`, {
            headers: sbHeaders
          });
          if (cfgRes.ok) {
            const rows = await cfgRes.json();
            const row = Array.isArray(rows) ? rows[0] : null;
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
        } catch (cfgErr) {
          console.error('Supabase config fetch failed:', cfgErr);
        }
      }
    }

    // Fallback to public business phone for owner if still empty
    if (ownerPhones.length === 0) {
      ownerPhones = ['966559023342'];
    }

    // Deduplicate phone lists
    ownerPhones = [...new Set(ownerPhones)];
    techPhones = [...new Set(techPhones)];

    // 2) Send automatic WhatsApp messages via Meta Cloud API
    let ownerNotified = 0;
    let techNotified = 0;

    if (waToken && phoneNumberId) {
      const ownerMsgAr = [
        `📅 حجز موعد جديد من موقع المبيعات`,
        `رقم الحجز: ${bookingId}`,
        `العميل: ${name}`,
        `الجوال: ${phoneLocal}`,
        `الموقع: ${locationText}`,
        `الخدمة: ${service}`,
        `التاريخ: ${aptDate}`,
        `الوقت: ${aptTime || 'حسب التنسيق'}`,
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
        `Time: ${aptTime || 'To be confirmed'}`,
        notes ? `Notes: ${notes}` : ''
      ].filter(Boolean).join('\n');

      for (const op of ownerPhones) {
        const r = await sendWaText(waToken, phoneNumberId, op, ownerMsgAr);
        if (r.ok) ownerNotified++;
      }
      for (const tp of techPhones) {
        const r = await sendWaText(waToken, phoneNumberId, tp, techMsgEn);
        if (r.ok) techNotified++;
      }
    }

    return res.status(200).json({
      ok: true,
      bookingId,
      saved,
      ownerNotified,
      techNotified,
      waConfigured: Boolean(waToken && phoneNumberId)
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: 'حدث خطأ أثناء تسجيل الحجز، يرجى المحاولة مرة أخرى أو التواصل عبر واتساب.'
    });
  }
}

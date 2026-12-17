خطوات نشر موقع المبيعات (منفصل عن تطبيق الكاشير) — dalil-alsyana.online
========================================================================

1. أنشئ مستودع جديد في GitHub باسم: dalil-alsyana-website (منفصل عن مستودع الكاشير).
2. ارفع جميع الملفات والمجلدات الموجودة في هذه الحزمة:
   - index.html
   - package.json
   - vercel.json
   - sitemap.xml
   - robots.txt
   - icon-192.png
   - icon-512.png
   - api/book-appointment.js
3. اربط المستودع بمشروع جديد في Vercel ثم أضف النطاق dalil-alsyana.online من Settings -> Domains.
4. لتفعيل حفظ المواعيد تلقائياً وإرسال رسائل واتساب التلقائية لك وللفني، أضف المتغيرات التالية في:
   Vercel Project -> Settings -> Environment Variables:
   - SUPABASE_URL          (نفس رابط مشروع Supabase المستخدم في الكاشير)
   - SUPABASE_ANON_KEY     (نفس مفتاح anon العام المستخدم في الكاشير)
   - WHATSAPP_TOKEN        (نفس توكن WhatsApp Cloud API)
   - PHONE_NUMBER_ID       (نفس Phone Number ID: 1495073787020425)
   اختياري (إذا لم تُضف سيقرأ الأرقام تلقائياً من إعدادات تطبيق الكاشير في Supabase):
   - OWNER_PHONES          (أرقام الملاك مفصولة بفاصلة، مثال: 0559023342)
   - TECH_PHONES           (أرقام الفنيين مفصولة بفاصلة)
5. بعد إضافة المتغيرات اضغط Redeploy في Vercel.
6. أضف https://dalil-alsyana.online/ في Google Search Console وأرسل sitemap.xml.

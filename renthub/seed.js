'use strict';
// بيانات تجريبية: node seed.js   (حسابات: demo1@renthub.test / demo2@renthub.test — كلمة المرور: demo12345)
const { db, hashPassword } = require('./db');

if (db.prepare('SELECT COUNT(*) c FROM users').get().c > 0 && !process.argv.includes('--force')) {
  console.log('القاعدة فيها بيانات أصلاً. استخدم --force للإضافة على أي حال.');
  process.exit(0);
}
const now = Date.now();
const mk = (n, e, p, c) => db.prepare('INSERT INTO users(name,email,phone,pass_hash,city,created_at) VALUES(?,?,?,?,?,?)')
  .run(n, e, p, hashPassword('demo12345'), c, now - 90 * 864e5).lastInsertRowid;
const u1 = mk('أحمد الخطيب', 'demo1@renthub.test', '0791111111', 'عمّان');
const u2 = mk('سارة العلي', 'demo2@renthub.test', '0782222222', 'إربد');

const L = [
  [u1, 'تويوتا كورولا 2022 للإيجار اليومي', 'سيارة نظيفة جداً، أوتوماتيك، تكييف ممتاز، تأمين شامل. الإيجار الأسبوعي والشهري بسعر أقل.', 'cars', 'عمّان', 25, 'day', 100, { brand: 'Toyota', model: 'Corolla', year: '2022', transmission: 'auto', fuel: 'petrol', driver: 'no' }],
  [u2, 'هيونداي سوناتا مع سائق للمناسبات', 'سيارة فخمة مع سائق محترف للأعراس والمناسبات والتوصيل للمطار.', 'cars', 'إربد', 60, 'day', null, { brand: 'Hyundai', model: 'Sonata', year: '2021', driver: 'yes' }],
  [u1, 'شقة مفروشة 3 غرف - عبدون', 'شقة فاخرة مفروشة بالكامل، طابق ثاني، إطلالة مميزة، قريبة من الخدمات. مناسبة للعائلات.', 'apartments', 'عمّان', 450, 'month', 450, { bedrooms: '3', bathrooms: '2', area: '165', furnished: 'yes' }],
  [u2, 'استوديو مفروش قرب الجامعة', 'استوديو نظيف ومريح للطلاب والموظفين، إنترنت ومياه وكهرباء مشمولة.', 'apartments', 'إربد', 180, 'month', 100, { bedrooms: '1', bathrooms: '1', area: '45', furnished: 'yes' }],
  [u1, 'فيلا مع مسبح للإيجار اليومي', 'فيلا واسعة مع مسبح وحديقة وشواء، تتسع لـ 15 شخص. مثالية للعطل والمناسبات.', 'houses', 'البحر الميت', 220, 'day', 200, { bedrooms: '5', bathrooms: '4', area: '420', furnished: 'yes' }],
  [u2, 'دراجة جبلية Trek احترافية', 'دراجة جبلية بحالة ممتازة مع خوذة وقفل. الإيجار بالساعة أو اليوم.', 'bikes', 'عمّان', 4, 'hour', 20, { brand: 'Trek', type: 'Mountain', condition: 'used' }],
  [u1, 'دراجة كهربائية للتنقل داخل المدينة', 'دراجة كهربائية جديدة، بطارية تكفي 60 كم، مناسبة للتنقل اليومي والسياحة.', 'bikes', 'العقبة', 12, 'day', 50, { brand: 'Xiaomi', condition: 'new' }],
  [u2, 'حفارة JCB للإيجار مع سائق', 'حفارة JCB 3CX بحالة فنية ممتازة، متوفرة لأعمال الحفر والتسوية. السعر مع المشغّل.', 'equipment', 'الزرقاء', 180, 'day', null, { brand: 'JCB', model: '3CX', year: '2019', capacity: '8 طن', driver: 'yes' }],
  [u1, 'رافعة شوكية (فورك ليفت) 3 طن', 'رافعة شوكية ديزل 3 طن، مناسبة للمستودعات والمصانع. إيجار شهري بخصم.', 'equipment', 'عمّان', 900, 'month', 500, { brand: 'Toyota', capacity: '3 طن', year: '2018' }],
  [u2, 'عدة حفر وتكسير بوش كاملة', 'مثقاب كهربائي، كسارة، مفكات وملحقات. مثالية للتجديدات المنزلية.', 'tools', 'عمّان', 10, 'day', 30, { brand: 'Bosch', condition: 'used' }],
  [u1, 'كاميرا Canon EOS R6 مع عدسات', 'كاميرا احترافية مع عدستين وحامل ثلاثي وبطاريات إضافية. للتصوير والفيديو.', 'electronics', 'عمّان', 45, 'day', 300, { brand: 'Canon', model: 'EOS R6', condition: 'used' }],
  [u2, 'خيمة وتجهيزات تخييم كاملة (4 أشخاص)', 'خيمة، أكياس نوم، فرشات، موقد وطاولة. جاهزة للرحلات في وادي رم والبترا.', 'outdoor', 'العقبة', 20, 'day', 40, { brand: 'Coleman', capacity: '4 أشخاص' }],
  [u1, 'فستان زفاف فاخر مقاس M', 'فستان زفاف بتصميم عصري، تم تنظيفه بعد كل استخدام. مع إمكانية التعديل.', 'fashion', 'عمّان', 80, 'day', 100, { size: 'M', condition: 'used' }],
  [u2, 'كراسي وطاولات وخيمة أفراح (100 شخص)', 'تأجير مستلزمات حفلات كاملة: كراسي، طاولات، إضاءة، خيمة. نوصل ونركّب.', 'events', 'الزرقاء', 150, 'day', null, { capacity: '100 شخص' }],
  [u1, 'دراجة مائية Yamaha للإيجار', 'دراجة مائية بحالة ممتازة مع سترات نجاة وتدريب سريع. شاطئ العقبة.', 'boats', 'العقبة', 70, 'hour', 150, { brand: 'Yamaha', year: '2022', capacity: '3 أشخاص', driver: 'no' }],
];
for (const [uid, title, desc, cat, city, price, unit, dep, attrs] of L) {
  db.prepare(`INSERT INTO listings(user_id,title,description,category,city,price,price_unit,currency,deposit,attrs,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(uid, title, desc, cat, city, price, unit, 'JOD', dep, JSON.stringify(attrs), now - Math.floor(Math.random() * 5 * 864e5), now);
}
console.log(`تم: 2 مستخدمين و ${L.length} إعلان تجريبي.\nدخول تجريبي: demo1@renthub.test / demo12345`);

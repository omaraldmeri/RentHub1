# تطبيق الموبايل الرسمي (أندرويد + آيفون)

التطبيق والموقع يستخدمون **نفس الكود والخادم**، فأي تحديث على الموقع يظهر بالتطبيق مباشرة.
عندك ثلاث طرق، من الأسرع للأكمل:

## 1) PWA — جاهز الآن، بدون متجر
بعد نشر الموقع على HTTPS: افتحه من الموبايل ← "إضافة إلى الشاشة الرئيسية" (أو زر **📲 ثبّت التطبيق** بأسفل الموقع).
يشتغل بملء الشاشة وبأيقونته.

## 2) تطبيق Capacitor للمتاجر (Google Play + App Store)
غلاف أصلي (native) حول الموقع. الإعداد جاهز في `capacitor.config.json`.

```bash
# 1) غيّر الرابط في capacitor.config.json إلى رابط موقعك الحقيقي (HTTPS)
npm init -y && npm i @capacitor/core @capacitor/cli @capacitor/android @capacitor/ios @capacitor/splash-screen @capacitor/push-notifications
npx cap add android      # يحتاج Android Studio
npx cap add ios          # يحتاج Mac + Xcode
npx cap sync
npx cap open android     # ثم Build → Generate Signed Bundle (AAB) وارفعه لـ Google Play
npx cap open ios         # ثم Archive وارفعه لـ App Store Connect
```

متطلبات المتاجر: حساب مطوّر (Google Play ≈ 25$ مرة واحدة، Apple ≈ 99$/سنة)، سياسة خصوصية، أيقونات `public/icon-512.png`.

> **مهم لآبل:** App Store ترفض التطبيقات التي هي مجرد موقع بلا قيمة إضافية. أضف على الأقل **إشعارات Push**
> للرسائل الجديدة (الإضافة `@capacitor/push-notifications` مثبّتة أعلاه) وكاميرا أصلية لرفع الصور.

## 3) أندرويد فقط عبر TWA (أخف طريقة لـ Google Play)
```bash
npm i -g @bubblewrap/cli
bubblewrap init --manifest https://YOUR-DOMAIN/manifest.webmanifest
bubblewrap build
```

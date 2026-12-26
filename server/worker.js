// まなびゲーム箱 有料プランのサーバー（Cloudflare Workers）
// - 料金表、Stripe での支払い、利用コードの発行、期限の確認、有料版の問題データの配信をします。
// - 問題データは KV（MN）に「pack:ゲーム名」で入れておきます（GitHub には置きません）。
//
// 必要な設定（Cloudflare のダッシュボード → Workers → 設定 → 変数とシークレット）
//   KV の割り当て  MN
//   シークレット   STRIPE_SECRET_KEY（sk_test_… / sk_live_…）, STRIPE_WEBHOOK_SECRET（whsec_…）,
//                  TOKEN_SECRET（長いランダムな文字列）, ADMIN_KEY（管理用の長いランダムな文字列）
//                  RESEND_API_KEY（任意。利用コードをメールで送るとき／お問い合わせをメールで知らせるとき）
//   変数           SITE_URL（例 https://xxxx.github.io/manabi）, MAIL_FROM（任意。例 まなびゲーム箱 <info@example.com>）, CONTACT_TO（任意。お問い合わせを知らせる先のメール）

// ---- 販売の受付。準備中は false（購入ページの buy.html の OPEN も同じにする）----
const SALES_OPEN = true;

// ---- 料金表（税込・円）。ここを変えると、購入ページの表示も変わります ----
// all（全教科）は中学受験の5教科。中高一貫コースは中学生向けの別のプランで、中学受験の全教科には入りません
// 中高一貫コースは教科ごと（ckokugo〜cshakai・cjoho）と、中高一貫コースの全教科（chuko）。値段は中学受験の1教科・全教科と同じ（2026-10-29変更）
const SUBJECTS = { kokugo: "国語", sansu: "算数", rika: "理科", shakai: "社会", shikou: "思考力", all: "全教科", ckokugo: "中高一貫 国語", csugaku: "中高一貫 数学", ceigo: "中高一貫 英語", crika: "中高一貫 理科", cshakai: "中高一貫 社会", cjoho: "中高一貫 情報", chuko: "中高一貫 全教科",
  kspin: "就活・資格 SPI非言語", kspig: "就活・資格 SPI言語", kitp: "就活・資格 ITパスポート", kfe: "就活・資格 基本情報技術者", kstat: "就活・資格 統計学", kboki: "就活・資格 簿記3級", ktoeic: "就活・資格 TOEIC英語", kbiz: "就活・資格 ビジネスマナー", career: "就活・資格 全教科",
  tsansu: "低学年 算数", tkokugo: "低学年 国語", tshikou: "低学年 思考力", tchishiki: "低学年 ちしき", teigaku: "低学年 全教科" };
const CHUKO_SUBJ = { ckokugo: "国語", csugaku: "数学", ceigo: "英語", crika: "理科", cshakai: "社会", cjoho: "情報" };
const isChuko = (s) => s === "chuko" || Object.prototype.hasOwnProperty.call(CHUKO_SUBJ, s);
// 就活・資格コース（大学生・社会人向け。games/career/ のゲーム）。教科ごと（k〜）と、コースの全教科（career）
const CAREER_SUBJ = { kspin: "SPI非言語", kspig: "SPI言語", kitp: "ITパスポート", kfe: "基本情報技術者", kstat: "統計学", kboki: "簿記3級", ktoeic: "TOEIC英語", kbiz: "ビジネスマナー" };
const isCareer = (s) => s === "career" || Object.prototype.hasOwnProperty.call(CAREER_SUBJ, s);
// 低学年コース（小学1〜3年生向け。games/teigaku/ のゲーム）。教科ごと（t〜）と、コースの全教科（teigaku）
const TEIGAKU_SUBJ = { tsansu: "算数", tkokugo: "国語", tshikou: "思考力", tchishiki: "ちしき" };
const isTeigaku = (s) => s === "teigaku" || Object.prototype.hasOwnProperty.call(TEIGAKU_SUBJ, s);
const courseOf = (s) => isTeigaku(s) ? "teigaku" : isCareer(s) ? "career" : isChuko(s) ? "chuko" : "juken";
// 継続割引：低学年→中学受験、中学受験→中高一貫、中高一貫→就活・資格 と、前のコースの利用コードで次のコースを買うときに使える
const PREV_COURSE = { juken: "teigaku", chuko: "juken", career: "chuko" };
// その利用コードの教科（tokenS）で、そのゲームの教科（subj）が使えるか
const covers = (tokenS, subj) => tokenS === subj || (tokenS === "all" && courseOf(subj) === "juken") || (tokenS === "chuko" && isChuko(subj)) || (tokenS === "career" && isCareer(subj)) || (tokenS === "teigaku" && isTeigaku(subj));
const PERIODS = {
  d1: { name: "1日", ms: 1 * 864e5 },
  w1: { name: "1週間", ms: 7 * 864e5 },
  m1: { name: "1ヵ月（30日）", ms: 30 * 864e5 },
  y1: { name: "1年（365日）", ms: 365 * 864e5 },
};
const PRICES = {
  kokugo: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  sansu: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  rika: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  shakai: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  shikou: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  all: { d1: 2000, w1: 4000, m1: 8000, y1: 40000 },
  ckokugo: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  csugaku: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  ceigo: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  crika: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  cshakai: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  cjoho: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  chuko: { d1: 2000, w1: 4000, m1: 8000, y1: 40000 },   // 中高一貫コースの全教科
  kspin: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  kspig: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  kitp: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  kfe: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  kstat: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  kboki: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  ktoeic: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  kbiz: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  career: { d1: 2000, w1: 4000, m1: 8000, y1: 40000 },   // 就活・資格コースの全教科
  tsansu: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  tkokugo: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  tshikou: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  tchishiki: { d1: 1000, w1: 2000, m1: 4000, y1: 20000 },
  teigaku: { d1: 2000, w1: 4000, m1: 8000, y1: 40000 },   // 低学年コースの全教科
};
// ---- 継続割引：前のコース（低学年→中学受験→中高一貫→就活・資格）のプランを買ったことがある人が、次のコースを買うときの割引（％）。0 にすると割引なし ----
// 前に買った利用コード（購入したもの。手で作ったコードは対象外）を入れると、1つのコードにつき1回だけ使えます
const CONTINUE_OFF = 20;
// ---- 有料版のゲームと教科 ----
// パックの「形」：配列か、問題の数、1問ごとの項目の名前（ぜんぶの問題の項目をあわせたもの）
function packShape(j) {
  const arr = Array.isArray(j) ? j : (j && Array.isArray(j.QS) ? j.QS : null), keys = new Set();
  (arr || []).forEach(x => { if (x && typeof x === "object" && !Array.isArray(x)) Object.keys(x).forEach(k => keys.add(k)); });
  if (!arr && j && typeof j === "object") Object.keys(j).forEach(k => keys.add(k));
  return { t: Array.isArray(j) ? "A" : "O", n: arr ? arr.length : null, k: [...keys].sort().slice(0, 40) };
}
// 形が同じとみなすか：配列かどうかが同じで、項目の名前が6割以上重なる（問題の数や、一部の問題にだけある項目のちがいは気にしない）
function sameShape(a, b) {
  if (!a || !b || a.t !== b.t) return false;
  const A = new Set(a.k || []), B = new Set(b.k || []); if (!A.size && !B.size) return true;
  let c = 0; A.forEach(k => { if (B.has(k)) c++; });
  return c / (A.size + B.size - c) >= 0.6;
}
// いちばん新しい管理画面（server/admin.html）のバージョン。admin.html の ADMIN_VERSION と同じにする
const ADMIN_LATEST = "2026-11-15.1";
// 文字列の SHA-256（16進数）。パックのハッシュ値に使う
async function sha256hex(t) { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join(""); }
const GAMES = { "t-bunsu": "tsansu", "t-graph": "tsansu", "t-en": "tsansu", "t-sakubun": "tkokugo", "t-kotowaza": "tkokugo", "rekinarabe": "shakai", "bunkashi": "shakai", "jinko": "shakai", "monogatari": "kokugo", "setsumei": "kokugo", "zuihitsu": "kokugo", "shidokkai": "kokugo", "kijutsu": "kokugo", "setsudan": "sansu", "hayasahi": "sansu", "tsurukame": "sansu", "wasa": "sansu", "kabusoku": "sansu", "tabibito": "sansu", "shigoto": "sansu", "shokuen": "sansu", "soneki": "sansu", "kisokusei": "sansu", "jiji2027": "shakai", "senchou": "shakai", "t-ensoku": "tsansu", "t-terakoya": "tsansu", "c-eiken5drama": "ceigo", "c-eiken2drama": "ceigo", "k-itnari": "kitp", "k-shukatsu": "kbiz", "c-eiken-p2pdrama": "ceigo", "c-eiken4drama": "ceigo", "c-eiken-p2drama": "ceigo", "c-eiken3drama": "ceigo", "c-eiken3vg": "ceigo", "c-eiken-p2news": "ceigo", "c-eiken5nari": "ceigo", "c-eiken-p2pnari": "ceigo", "c-eiken4nari": "ceigo", "c-eiken-p2-nari": "ceigo", "c-eiken3-nari": "ceigo", "kishoyoho": "shakai", "kisha": "kokugo", "kenchiku": "sansu", "chishitsu": "rika", "tantei": "shikou", "tenmon": "rika", "diagram": "sansu", "kokuren": "shakai", "k-bokinari": "kboki", "t-tabi": "tchishiki", "t-omise": "tsansu", "t-sekai": "tchishiki", "t-anzen": "tchishiki", "t-gyoji": "tchishiki", "t-ikinari": "tchishiki", "t-tabemono": "tchishiki", "chocho": "shakai", "meiji-daijin": "shakai", "sengo-daijin": "shakai", "sengoku-daimyo": "shakai", "edo-hanshu": "shakai", "c-tour": "cshakai", "c-rome": "cshakai", "c-rome2": "cshakai", "nara-kokushi": "shakai", "c-shugaku": "cshakai", "shugaku": "shakai", "c-sangoku": "cshakai", "c-shinheishi": "cshakai", "c-ashigaru": "cshakai", "c-eigotabi": "ceigo", "sangyo": "shakai", "k-shinnyu": "kbiz", "kojinari": "kokugo", "c-sugakusha": "csugaku", "tencho": "sansu", "mizutabi": "rika",
  chusho: "kokugo", bungo: "kokugo", setsuzoku: "kokugo", kanji: "kokugo", shinjo: "kokugo", hyoron: "kokugo", jukugo: "kokugo", keigo: "kokugo", koji: "kokugo", hyogen: "kokugo", yoyaku: "kokugo", hantaigo: "kokugo", hinshi: "kokugo", hyakunin: "kokugo", kakariuke: "kokugo",
  kotowaza: "kokugo", sanji: "kokugo", yojikanji: "kokugo",
  "keisan-kufu": "sansu", "kiriyoku-slide": "sansu", "kanyouku-slide": "kokugo", "kotowaza-slide": "kokugo", "kotonoha-slide": "kokugo", "rpg-kotoba": "kokugo", "tokushu-puzzle": "sansu", wariai: "sansu", gyakusan: "sansu", baai: "sansu", seishitsu: "sansu", hayasa: "sansu", menseki: "sansu", kakudo: "sansu", soji: "sansu", "enshu": "sansu", "rittai": "sansu", "mizu": "sansu", "idou": "sansu", "tenidou": "sansu", "shiryo": "sansu", "wariai2": "sansu", "tokushu2": "sansu", "hojin": "sansu", "hirei": "sansu", "tani": "sansu", kisoku: "shikou", tenkai: "shikou", ronri: "shikou", michi: "shikou", heimen: "shikou", sujitsunagi: "shikou", shikitsume: "shikou", tsumiki: "shikou", building: "shikou", nanpure: "shikou", robot: "shikou", origami: "shikou", hitofude: "shikou", mushikui: "shikou", mikata: "shikou", tenbin: "shikou", slide: "shikou", "kazukotoba": "shikou", "katakanahenshin": "shikou", "mojikakure": "shikou", "kanjimeiro": "shikou", "kumiawase": "shikou", "oritatami": "shikou", "saikorogoukei": "shikou", "youbi": "shikou", "enosuiri": "shikou", "doorkagi": "shikou", "nenrei": "shikou", "narabijun": "shikou", "knight": "shikou", "shogikoma": "shikou", "sugoroku": "shikou", "sort": "shikou", "pixel": "shikou", "wakaremichi": "shikou", "kansuu": "shikou", "kaimono": "shikou", "cardate": "shikou", "jikanwari": "shikou", "tournament": "shikou", "kukubingo": "shikou", "sakasapyramid": "shikou", "mahocard": "shikou", "kaiten": "shikou", "senkakomi": "shikou", "kazucard": "shikou", "shiritorinarabe": "shikou", "kakusu": "shikou", "nakamahazure": "shikou", "igo": "shikou", "flowchart": "shikou", "tiling": "shikou", "himo": "shikou", "domino": "shikou", "aiueo": "shikou", "hantaipair": "shikou", "kotowazagattai": "shikou", "kutouten": "shikou", "douon": "shikou", "dajare": "shikou", "onomatope": "shikou", "kanyoue": "shikou", "kaleido": "shikou", "katachikazu": "shikou", "kagee": "shikou", "wakeru": "shikou", "kagamidokei": "shikou", "sankakujin": "shikou", "shima": "shikou", "calendar": "shikou", "okane": "shikou", "tokeizan": "shikou", "league": "shikou", "boushi": "shikou", "sekigime": "shikou", "janken": "shikou", "ippou": "shikou", "kanjicross": "shikou", "bushu": "shikou", "jukushiri": "shikou", "hashigo": "shikou", "skeleton": "shikou", "angou": "shikou", "pentomino": "shikou", "taishomoyo": "shikou", "ironuri": "shikou", "korogashi": "shikou", "kame": "shikou", "komachi": "shikou", "tashicross": "shikou", "keisanblock": "shikou", "futougou": "shikou", "hashikake": "shikou", "shojiki": "shikou", "hannin": "shikou", "ishitobi": "shikou", "reversi": "shikou", "crossword": "shikou", "kanjitashi": "shikou", "jukujuji": "shikou", "shiritori": "shikou", "kotobasagashi": "shikou", "anagram": "shikou", "sakasakotoba": "shikou", "nazonazo": "shikou", "tentsunagi": "shikou", "haguruma": "shikou", "hoshigata": "shikou", "kukumoyou": "shikou", "tangram": "shikou", "tsukure": "shikou", "kazumeiro": "shikou", "kazuate": "shikou", "marubatsu": "shikou", "jintori": "shikou", "hanoi": "shikou", "lightsout": "shikou", "flow": "shikou", "narabe": "shikou", "lamp": "shikou", "ishitori": "shikou", "nonogram": "shikou", "mahojin": "shikou", "matchbou": "shikou", "aburawake": "shikou", "zukeikazu": "shikou", "kagami": "shikou",
  genshi: "shakai", asuka: "shakai", nara: "shakai", kamakura: "shakai", taisho: "shakai", muromachi: "shakai", sengoku: "shakai", nariki: "shakai", shikumi: "shakai", "chiri-sugoroku": "shakai", "sekai-sugoroku": "shakai", "edo-zenki": "shakai", "edo-chuki": "shakai", "edo-koki": "shakai",
  "meiji-zenki": "shakai", "meiji-koki": "shakai", "sekai-chizu": "shakai", chizukigou: "shakai", heian: "shakai", sengo: "shakai", chikei: "shakai", kiko: "shakai", nogyo: "shakai", suisan: "shakai", kogyo: "shakai", boeki: "shakai", koumin: "shakai", todofuken: "shakai",
  yojijukugo300: "kokugo", kanyouku300: "kokugo",
  // 中高一貫コース（games/chuko/ のゲーム）は、フォルダの教科で ckokugo・csugaku・ceigo・crika・cshakai・cjoho のどれかを書く
  "c-sansu-sugaku": "csugaku", "c-seifu": "csugaku", "c-eigo1": "ceigo", "c-kobun": "ckokugo", "c-kogo": "ckokugo", "c-hoteishiki": "csugaku", "c-hirei": "csugaku", "c-heimen": "csugaku", "c-kukan": "csugaku", "c-data1": "csugaku", "c-zusei": "csugaku", "c-seisu": "csugaku", "c-su3a": "csugaku", "c-su3b": "csugaku", "c-koji": "ckokugo", "c-shosetsu": "ckokugo", "c-kobun3": "ckokugo", "c-genso": "crika", "c-eigo-kako": "ceigo", "c-kobun2": "ckokugo", "c-eiken3": "ceigo", "c-sekai1": "cshakai", "c-sekainari": "cshakai", "c-sekai2": "cshakai", "c-sekai3": "cshakai", "c-sekai4": "cshakai", "c-nihon1": "cshakai", "c-nihon2": "cshakai", "c-nihon3": "cshakai", "c-jshi1": "cshakai", "c-jshi2": "cshakai", "c-jshi3": "cshakai", "c-jshi4": "cshakai", "c-jshi5": "cshakai", "c-butsuri1": "crika", "c-butsuri2": "crika", "c-butsuri3": "crika", "c-kagaku1": "crika", "c-kagaku2": "crika", "c-kagaku3": "crika", "c-eiken-p2a": "ceigo", "c-eiken-p2b": "ceigo", "c-eiken2a": "ceigo", "c-eiken2b": "ceigo", "c-ronri1": "ckokugo", "c-ronri2": "ckokugo", "c-ronri3": "ckokugo", "c-hyogen": "ckokugo", "c-renritsu": "csugaku", "c-ichiji": "csugaku", "c-zukei2": "csugaku", "c-kakuritsu": "csugaku", "c-tenkai": "csugaku", "c-niji": "csugaku", "c-sanheiho": "csugaku", "c-su1": "csugaku", "c-sankaku": "csugaku", "c-baai": "csugaku", "c-su2a": "csugaku", "c-su2b": "csugaku", "c-su2c": "csugaku", "c-su2d": "csugaku", "c-su2e": "csugaku", "c-sub": "csugaku", "c-suc": "csugaku", "c-sub2": "csugaku", "c-suc2": "csugaku", "c-seibutsu1": "crika", "c-seibutsu2": "crika", "c-seibutsu3": "crika", "c-chigaku1": "crika", "c-chigaku2": "crika", "c-chigaku3": "crika", "c-pk1": "crika", "c-pk2": "crika", "c-pk3": "crika", "c-pk4": "crika", "c-pk5": "crika", "c-ck1": "crika", "c-ck2": "crika", "c-ck3": "crika", "c-ck4": "crika", "c-bk1": "crika", "c-bk2": "crika", "c-bk3": "crika", "c-bk4": "crika", "c-ek1": "crika", "c-ek2": "crika", "c-ek3": "crika", "c-ph1": "crika", "c-ph2": "crika", "c-ph3": "crika", "c-ph4": "crika", "c-ph5": "crika", "c-ch1": "crika", "c-ch2": "crika", "c-ch3": "crika", "c-ch4": "crika", "c-bi1": "crika", "c-bi2": "crika", "c-bi3": "crika", "c-bi4": "crika", "c-bunpo1": "ckokugo", "c-bunpo2": "ckokugo", "c-kanji1": "ckokugo", "c-kanji2": "ckokugo", "c-goku": "ckokugo", "c-koten": "ckokugo", "c-kanbun": "ckokugo", "c-inbun": "ckokugo", "c-chiri1": "cshakai", "c-chiri2": "cshakai", "c-chiri3": "cshakai", "c-chiri4": "cshakai", "c-chiri5": "cshakai", "c-komin1": "cshakai", "c-komin2": "cshakai", "c-komin3": "cshakai", "c-komin4": "cshakai", "c-komin5": "cshakai", "c-chirisogo": "cshakai", "c-rekisogo": "cshakai", "c-tankyu": "cshakai", "c-kokyo": "cshakai", "c-seikei": "cshakai", "c-rinri": "cshakai", "c-pic-place": "ceigo", "c-pic-move": "ceigo", "c-pic-action": "ceigo", "c-pic-number": "ceigo", "c-pic-shape": "ceigo", "c-pic-words": "ceigo", "c-pic-story": "ceigo", "c-eg-mirai": "ceigo", "c-eg-jodoshi": "ceigo", "c-eg-gimonshi": "ceigo", "c-eg-setsuzoku": "ceigo", "c-eg-zenchi": "ceigo", "c-eg-futei": "ceigo", "c-eg-domei": "ceigo", "c-eg-hikaku": "ceigo", "c-eg-ukemi": "ceigo", "c-eg-kanryo": "ceigo", "c-eg-bunshi": "ceigo", "c-eg-kankei": "ceigo", "c-eg-kansetsu": "ceigo", "c-eg-katei": "ceigo", "c-eg-kaiwa": "ceigo", "c-eg-dokkai": "ceigo", "c-hg-bunkei": "ceigo", "c-hg-jisei": "ceigo", "c-hg-jodoshi": "ceigo", "c-hg-katei": "ceigo", "c-hg-kankei": "ceigo", "c-hg-bunshikobun": "ceigo", "c-hg-hikaku": "ceigo", "c-hg-mumeishi": "ceigo", "c-hg-tochi": "ceigo", "c-hg-sakubun": "ceigo", "c-eiken5": "ceigo", "c-eiken4": "ceigo", "c-eiken-p2pa": "ceigo", "c-eiken-p2pb": "ceigo", "c-eiken-p1a": "ceigo", "c-eiken-p1b": "ceigo", "c-eiken-wmail": "ceigo", "c-eiken-wyoyaku": "ceigo", "c-eiken-l1": "ceigo", "c-eiken-l2": "ceigo", "c-eiken-l3": "ceigo", "c-joho1": "cjoho", "c-joho2": "cjoho", "c-joho3": "cjoho", "c-joho4": "cjoho", "c-joho5": "cjoho", "c-joho6": "cjoho", "c-joho7": "cjoho", "c-joho8": "cjoho", "c-joho9": "cjoho", "k-spin1": "kspin", "k-spin2": "kspin", "k-spin3": "kspin", "k-spin4": "kspin", "k-spin5": "kspin", "k-spig1": "kspig", "k-spig2": "kspig", "k-spig3": "kspig", "k-ip1": "kitp", "k-ip2": "kitp", "k-ip3": "kitp", "k-ip4": "kitp", "k-ipai": "kitp", "k-fe1": "kfe", "k-fe2": "kfe", "k-fe3": "kfe", "k-stat1": "kstat", "k-stat2": "kstat", "k-stat3": "kstat", "k-boki1": "kboki", "k-boki2": "kboki", "k-boki3": "kboki", "k-toeic1": "ktoeic", "k-toeic2": "ktoeic", "k-toeic3": "ktoeic", "t-kazu": "tsansu", "t-tashihiki": "tsansu", "t-kuku": "tsansu", "t-warizan": "tsansu", "t-tokei": "tsansu", "t-tani": "tsansu", "t-katachi": "tsansu", "t-bunshodai": "tsansu", "t-kana": "tkokugo", "t-kanji1": "tkokugo", "t-kanji2": "tkokugo", "t-kanji3": "tkokugo", "t-kotoba": "tkokugo", "t-bun": "tkokugo", "t-yomi": "tkokugo", "t-zukei": "tshikou", "t-moyou": "tshikou", "t-kimari": "tshikou", "t-meiro": "tshikou", "t-ohanashi": "tshikou", "t-suiri": "tshikou", "t-program": "tshikou", "t-ikimono": "tchishiki", "t-fushigi": "tchishiki", "t-chizu": "tchishiki", "t-jinbutsu": "tchishiki", "t-oshigoto": "tchishiki", "t-ijin": "tchishiki",
  "ikimono-shima": "rika", "nazotoki-kagaku2": "rika", "nazotoki-kagaku3": "rika", "nazotoki-shinbun2": "kokugo", "nazotoki-shinbun3": "kokugo", "rika-slide": "rika", tentai: "rika", denki: "rika", tekobane: "rika", suiyoeki: "rika", yokai: "rika", rikakeisan: "rika", jikken: "rika", energy: "rika", kukimizu: "rika", jintaikeisan: "rika", shokubutsu: "rika", dobutsu: "rika", nensho: "rika", kisho: "rika", chiso: "rika", furiko: "rika", hikari: "rika", ondo: "rika", jishaku: "rika", biseibutsu: "rika", ikinari: "rika", "hakase-b": "rika", "hakase-k": "rika", kankyo: "rika", kigu: "rika",
};
const CONTACT_KINDS = ["有料版・利用コードについて", "お支払い・返金について", "問題のまちがいについて", "ゲームの不具合について", "個人情報の取り扱いについて", "その他"];
const MAX_DEVICES = 3;            // 1つの利用コードで使える端末の数
const START_LIMIT = 180 * 864e5;  // 購入から使い始めるまでの期限（180日）
const TOKEN_TTL = 7 * 864e5;      // 端末に渡す「通行証」の長さ（期限より短ければ、期限の方が優先）
// 失敗の回数制限（総当たり対策）。同じ接続元（IP）からの「失敗」だけを数え、上限をこえたら時間枠が終わるまで受け付けない
//   code  … 利用コードの入力（端末で使う・継続割引の確認）で「見つからない」
//   admin … 管理画面の管理キーちがい
const RATE_LIMITS = { code: { max: 10, win: 15 * 6e4 }, admin: { max: 5, win: 15 * 6e4 } };

const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function hmac(secret, msg) {
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
// 回数制限のしくみ。IP はそのまま残さず、ハッシュにして時間枠ごとのキーにする
async function failGate(env, req, kind, now) {
  const L = RATE_LIMITS[kind], ip = req.headers.get("CF-Connecting-IP") || "?";
  const slot = Math.floor(now / L.win), key = `rl:${kind}:${hex(await hmac(env.TOKEN_SECRET || "x", ip)).slice(0, 16)}:${slot}`;
  const n = Number((await env.MN.get(key)) || 0);
  return {
    blocked: n >= L.max,
    retry: Math.ceil(((slot + 1) * L.win - now) / 6e4),   // あと何分で受け付けるか
    fail: () => env.MN.put(key, String(n + 1), { expirationTtl: Math.ceil(L.win / 1000) + 600 }),
  };
}
const tooMany = (env, req, g) => fail(env, req, 429, "too_many", { retry: g.retry });
function safeEq(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }

// 利用コード：まぎらわしい文字（0/O, 1/I/L）を使わない 12文字 → MN-XXXX-XXXX-XXXX
const ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function newCode() {
  const r = crypto.getRandomValues(new Uint8Array(12));
  const s = [...r].map((b) => ALPHA[b % ALPHA.length]).join("");
  return `MN-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}
const normCode = (s) => {
  const t = String(s || "").normalize("NFKC").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^MN/, "");
  return t.length === 12 ? `MN-${t.slice(0, 4)}-${t.slice(4, 8)}-${t.slice(8)}` : null;
};

function cors(env, req) {
  const origin = req.headers.get("Origin") || "";
  let allow = "*";
  // 管理用（admin.html をパソコンで直接開いて使う）は、管理キーで守るのでどこからでも受けつける
  if (new URL(req.url).pathname.startsWith("/api/admin/")) return { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS", "Access-Control-Allow-Headers": "Content-Type,X-Admin-Key" };
  try { if (env.SITE_URL) allow = new URL(env.SITE_URL).origin; } catch (e) {}
  if (origin && (origin === allow || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) allow = origin;
  return { "Access-Control-Allow-Origin": allow, "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS", "Access-Control-Allow-Headers": "Content-Type,Authorization,X-Admin-Key", "Vary": "Origin" };
}
const json = (env, req, data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors(env, req) } });
const fail = (env, req, status, error, extra = {}) => json(env, req, { error, ...extra }, status);

// ---- Stripe ----
async function stripe(env, method, path, params) {
  const body = params ? new URLSearchParams(params).toString() : undefined;
  const r = await fetch("https://api.stripe.com/v1/" + path, {
    method, body,
    headers: { Authorization: "Bearer " + env.STRIPE_SECRET_KEY, ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
  });
  const d = await r.json();
  if (!r.ok) throw new Error((d.error && d.error.message) || "Stripe error");
  return d;
}
async function verifyStripe(env, req, raw) {
  const h = req.headers.get("Stripe-Signature") || "";
  const parts = Object.fromEntries(h.split(",").map((p) => p.split("=")));
  const t = parts.t, v1 = h.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!t || !v1.length || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const sig = hex(await hmac(env.STRIPE_WEBHOOK_SECRET, `${t}.${raw}`));
  return v1.some((v) => safeEq(v, sig));
}

// ---- 利用コード ----
const getRec = async (env, code) => { const v = await env.MN.get("code:" + code); return v ? JSON.parse(v) : null; };
const putRec = (env, code, rec) => env.MN.put("code:" + code, JSON.stringify(rec));
async function issueForSession(env, s) {
  if (s.payment_status !== "paid") return null;
  const done = await env.MN.get("sess:" + s.id);
  if (done) return JSON.parse(done);
  const sub = s.metadata && s.metadata.subject, per = s.metadata && s.metadata.period;
  if (!PRICES[sub] || !PRICES[sub][per]) throw new Error("bad metadata");
  const code = newCode();
  const prev = (s.metadata && s.metadata.prev) || "";
  const rec = { s: sub, p: per, created: Date.now(), devices: [], session: s.id, amount: s.amount_total, email: (s.customer_details && s.customer_details.email) || "", ...(prev ? { prev } : {}) };
  await putRec(env, code, rec);
  if (prev) { const pr = await getRec(env, prev); if (pr && !pr.contUsed) { pr.contUsed = s.id; await putRec(env, prev, pr); } }   // 継続割引に使ったしるし
  const out = { code, subject: sub, period: per };
  await env.MN.put("sess:" + s.id, JSON.stringify(out));
  if (env.RESEND_API_KEY && rec.email) {
    try { await mailCode(env, rec.email, out); } catch (e) {}
  }
  return out;
}
async function mailCode(env, to, o) {
  const site = env.SITE_URL || "";
  const text = `まなびゲーム箱をご購入いただき、ありがとうございます。\n\n利用コード：${o.code}\nプラン：${SUBJECTS[o.subject]}・${PERIODS[o.period].name}\n\n有料版のゲームを開いて、この利用コードを入れてください。\n利用期間は、はじめてコードを入れたときから始まります（購入から180日以内に使い始めてください）。\n1つのコードで${MAX_DEVICES}台まで使えます。\n\n利用コードの入力・確認：${site}/plan.html\n\nこのメールは送信専用です。`;
  await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM || "まなびゲーム箱 <onboarding@resend.dev>", to: [to], subject: "【まなびゲーム箱】利用コードのお知らせ", text }),
  });
}
async function makeToken(env, payload) {
  const body = b64u(enc.encode(JSON.stringify(payload)));
  return body + "." + b64u(await hmac(env.TOKEN_SECRET, body));
}
async function readToken(env, tok) {
  const [body, sig] = String(tok || "").split(".");
  if (!body || !sig) return null;
  if (!safeEq(sig, b64u(await hmac(env.TOKEN_SECRET, body)))) return null;
  try { return JSON.parse(new TextDecoder().decode(fromB64u(body))); } catch (e) { return null; }
}
// 継続割引に使える利用コードか（買うコースの1つ前のコースのプランで、購入したもので、まだ割引に使っていない）
async function continueRec(env, raw, target) {
  const code = normCode(raw); if (!code) return { error: "bad_code" };
  const rec = await getRec(env, code);
  if (!rec) return { error: "not_found" };
  const want = PREV_COURSE[courseOf(target || "chuko")];
  if (rec.revoked || rec.manual || !want || courseOf(rec.s) !== want) return { error: "not_eligible" };
  if (rec.contUsed) return { error: "used" };
  return { code, rec };
}
const offPrice = (amount) => Math.round(amount * (100 - CONTINUE_OFF) / 1000) * 10;
function statusOf(rec, now) {
  if (rec.revoked) return "revoked";
  if (rec.exp) return now < rec.exp ? "active" : "expired";
  return now - rec.created < START_LIMIT ? "unused" : "expired";
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname.replace(/\/+$/, ""), now = Date.now();
    if (req.method === "OPTIONS") return new Response(null, { headers: cors(env, req) });
    try {
      // 料金表
      if (p === "/api/plans" && req.method === "GET")
        return json(env, req, { subjects: SUBJECTS, periods: Object.fromEntries(Object.entries(PERIODS).map(([k, v]) => [k, v.name])), prices: PRICES, continueOff: CONTINUE_OFF, maxDevices: MAX_DEVICES, games: GAMES, test: String(env.STRIPE_SECRET_KEY || "").startsWith("sk_test") });

      // 運営からの緊急のお知らせ（全ページの上に帯で出す）。なければ null
      if (p === "/api/notice" && req.method === "GET") {
        const n = await env.MN.get("notice");
        return json(env, req, { notice: n ? JSON.parse(n) : null });
      }

      // 継続割引が使えるか（購入ページで、前の利用コードを入れたとき）
      if (p === "/api/continue" && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        if (!CONTINUE_OFF) return fail(env, req, 400, "no_discount");
        const g = await failGate(env, req, "code", now);
        if (g.blocked) return tooMany(env, req, g);
        const r = await continueRec(env, b.code, b.subject);
        if (r.error === "not_found") await g.fail();
        return r.error ? fail(env, req, r.error === "not_found" ? 404 : 400, r.error) : json(env, req, { ok: true, code: r.code, off: CONTINUE_OFF });
      }

      // 支払いページへ
      if (p === "/api/checkout" && req.method === "POST") {
        if (!SALES_OPEN) return fail(env, req, 503, "noapi");
        const b = await req.json().catch(() => ({}));
        let amount = PRICES[b.subject] && PRICES[b.subject][b.period];
        if (!amount) return fail(env, req, 400, "bad_plan");
        let prev = "";
        if (b.prev && PREV_COURSE[courseOf(b.subject)] && CONTINUE_OFF) {
          const r = await continueRec(env, b.prev, b.subject);
          if (r.error) return fail(env, req, 400, r.error);
          prev = r.code; amount = offPrice(amount);
        }
        const site = (env.SITE_URL || "").replace(/\/$/, "");
        const name = `まなびゲーム箱 有料版（${SUBJECTS[b.subject]}・${PERIODS[b.period].name}）${prev ? `継続割引${CONTINUE_OFF}%` : ""}`;
        const s = await stripe(env, "POST", "checkout/sessions", {
          mode: "payment", locale: "ja",
          // Stripe が販売者になる「Managed Payments」は使わない（販売者は当サイト。特商法の表記もこちら）
          "managed_payments[enabled]": "false",
          "line_items[0][quantity]": "1",
          "line_items[0][price_data][currency]": "jpy",
          "line_items[0][price_data][unit_amount]": String(amount),
          "line_items[0][price_data][product_data][name]": name,
          "line_items[0][price_data][product_data][description]": "利用コードで使う有料版。利用期間は、はじめてコードを入れたときから始まります。自動更新はありません。",
          "metadata[subject]": b.subject, "metadata[period]": b.period, ...(prev ? { "metadata[prev]": prev } : {}),
          "payment_intent_data[metadata][subject]": b.subject, "payment_intent_data[metadata][period]": b.period,
          success_url: `${site}/buy.html?session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${site}/buy.html?canceled=1&s=${b.subject}`,
        });
        return json(env, req, { url: s.url });
      }

      // 支払いのあと：利用コードを受け取る
      if (p === "/api/order" && req.method === "GET") {
        const id = url.searchParams.get("session_id") || "";
        if (!/^cs_[A-Za-z0-9_]+$/.test(id)) return fail(env, req, 400, "bad_session");
        const done = await env.MN.get("sess:" + id);
        if (done) return json(env, req, JSON.parse(done));
        const s = await stripe(env, "GET", "checkout/sessions/" + id);
        const out = await issueForSession(env, s);
        return out ? json(env, req, out) : fail(env, req, 402, "not_paid");
      }

      // Stripe からの知らせ（支払い完了）
      if (p === "/api/webhook" && req.method === "POST") {
        const raw = await req.text();
        if (!(await verifyStripe(env, req, raw))) return new Response("bad signature", { status: 400 });
        const ev = JSON.parse(raw);
        if (ev.type === "checkout.session.completed" || ev.type === "checkout.session.async_payment_succeeded") await issueForSession(env, ev.data.object);
        return new Response("ok");
      }

      // 利用コードを端末で使う
      if (p === "/api/activate" && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const code = normCode(b.code), dev = String(b.device || "").slice(0, 64);
        if (!code || dev.length < 8) return fail(env, req, 400, "bad_code");
        const g = await failGate(env, req, "code", now);
        if (g.blocked) return tooMany(env, req, g);
        const rec = await getRec(env, code);
        if (!rec) { await g.fail(); return fail(env, req, 404, "not_found"); }
        const st = statusOf(rec, now);
        if (st === "revoked") return fail(env, req, 403, "revoked");
        if (st === "expired") return fail(env, req, 410, "expired", { exp: rec.exp || null });
        if (!rec.devices.includes(dev)) {
          if (rec.devices.length >= MAX_DEVICES) return fail(env, req, 403, "devices", { max: MAX_DEVICES });
          rec.devices.push(dev);
        }
        if (!rec.exp) { rec.start = now; rec.exp = now + PERIODS[rec.p].ms; }
        await putRec(env, code, rec);
        const token = await makeToken(env, { c: code, d: dev, s: rec.s, exp: rec.exp, t: Math.min(rec.exp, now + TOKEN_TTL) });
        return json(env, req, { code, subject: rec.s, period: rec.p, start: rec.start, exp: rec.exp, token });
      }

      // 有料版の問題データ
      const pm = p.match(/^\/api\/pack\/([a-z0-9-]+)$/);
      if (pm && req.method === "GET") {
        const game = pm[1], subj = GAMES[game];
        if (!subj) return fail(env, req, 404, "no_game");
        const tk = await readToken(env, (req.headers.get("Authorization") || "").replace(/^Bearer\s+/, ""));
        if (!tk) return fail(env, req, 401, "bad_token");
        if (!covers(tk.s, subj)) return fail(env, req, 403, "subject");
        if (now >= tk.exp) return fail(env, req, 410, "expired", { exp: tk.exp });
        if (now >= tk.t) return fail(env, req, 401, "renew");
        const rec = await getRec(env, tk.c);
        if (!rec || rec.revoked || !rec.devices.includes(tk.d)) return fail(env, req, 403, "revoked");
        const data = await env.MN.get("pack:" + game);
        if (!data) return fail(env, req, 503, "no_data");
        return new Response(data, { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store", ...cors(env, req) } });
      }

      // お問い合わせ（フォームから）。KV に「msg:時刻-乱数」で保存し、管理画面で読む
      if (p === "/api/contact" && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        if (b.hp) return json(env, req, { ok: true });            // 人には見えない欄に入力がある＝ロボット。保存しない
        const str = (v, n) => String(v == null ? "" : v).normalize("NFKC").replace(/\u0000/g, "").trim().slice(0, n);
        const m = { kind: str(b.kind, 40), title: str(b.title, 100), body: String(b.body == null ? "" : b.body).replace(/\u0000/g, "").trim().slice(0, 3000),
          name: str(b.name, 60), email: str(b.email, 200), code: str(b.code, 30), page: str(b.page, 200) };
        if (!CONTACT_KINDS.includes(m.kind) || !m.title || !m.body) return fail(env, req, 400, "bad_contact");
        if (m.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m.email)) return fail(env, req, 400, "bad_email");
        if (Number(b.t) > 0 && now - Number(b.t) < 3000) return json(env, req, { ok: true });   // 開いて3秒以内の送信＝ロボットとみなす
        const ip = req.headers.get("CF-Connecting-IP") || "?";
        const rk = `rl:contact:${hex(await hmac(env.TOKEN_SECRET || "x", ip)).slice(0, 16)}:${Math.floor(now / 36e5)}`;
        const n = Number((await env.MN.get(rk)) || 0);
        if (n >= 5) return fail(env, req, 429, "too_many");       // 1時間に5通まで
        await env.MN.put(rk, String(n + 1), { expirationTtl: 7200 });
        const id = `${now}-${hex(crypto.getRandomValues(new Uint8Array(4)))}`;
        await env.MN.put("msg:" + id, JSON.stringify({ id, at: now, ...m, done: false }));
        if (env.RESEND_API_KEY && env.CONTACT_TO) {               // 任意：届いたことをメールで知らせる
          await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({ from: env.MAIL_FROM || "まなびゲーム箱 <onboarding@resend.dev>", to: [env.CONTACT_TO], subject: "【まなびゲーム箱】お問い合わせ：" + m.title,
              text: `項目：${m.kind}\nタイトル：${m.title}\nお名前：${m.name || "（なし）"}\n返信先：${m.email || "（なし）"}\n利用コード：${m.code || "（なし）"}\n\n${m.body}\n\n管理画面（admin.html）の「お問い合わせ」で確認できます。` }) }).catch(() => {});
        }
        return json(env, req, { ok: true, id });
      }

      // ---- 管理用（X-Admin-Key が必要） ----
      if (p.startsWith("/api/admin/")) {
        const key = req.headers.get("X-Admin-Key") || "";
        const g = await failGate(env, req, "admin", now);
        if (g.blocked) return tooMany(env, req, g);       // 正しいキーでも、上限をこえている間は受け付けない
        if (!env.ADMIN_KEY || !safeEq(key, env.ADMIN_KEY)) { await g.fail(); return fail(env, req, 401, "admin"); }
        const ap = p.slice("/api/admin/".length);
        if (ap === "info" && req.method === "GET") {     // 接続の確認と、問題データが入っているか
          // 1回の一覧取得でまとめて調べる（ゲームが増えても処理時間の上限をこえないように）
          const have = new Set(); let cur;
          do { const l = await env.MN.list({ prefix: "pack:", cursor: cur }); l.keys.forEach(k => have.add(k.name.slice(5))); cur = l.list_complete ? null : l.cursor; } while (cur);
          const packs = {};
          for (const g of Object.keys(GAMES)) packs[g] = have.has(g);
          return json(env, req, { ok: true, test: String(env.STRIPE_SECRET_KEY || "").startsWith("sk_test"), site: env.SITE_URL || "", packs, adminLatest: ADMIN_LATEST });
        }
        const gm = ap.match(/^pack\/([a-z0-9-]+)$/);
        if (gm && req.method === "PUT") {               // 問題データを入れる
          if (!GAMES[gm[1]]) return fail(env, req, 404, "no_game");
          const g = gm[1], t = await req.text(); let j; try { j = JSON.parse(t); } catch (e) { return fail(env, req, 400, "bad_json"); }
          const sha = await sha256hex(t);   // 入れたものが最新か、PACKS.md のハッシュ値とくらべられるように、いっしょに記録する
          const shape = packShape(j);
          const cur = await env.MN.getWithMetadata("pack:" + g);
          if (cur && cur.value != null && cur.value !== t) {
            // いま入っているものと「形」が大きくちがうときは止める（ちがうゲームのパックで上書きするのを防ぐ）。?force=1 なら入れる
            let old = cur.metadata && cur.metadata.shape; if (!old) { try { old = packShape(JSON.parse(cur.value)); } catch (e) { old = null; } }
            if (old && !sameShape(old, shape) && url.searchParams.get("force") !== "1") return json(env, req, { error: "shape", game: g, now: old, new: shape }, 409);
            // 上書きする前に、いま入っているものを「1つ前」として残す
            await env.MN.put("packprev:" + g, cur.value, { metadata: Object.assign({}, cur.metadata || {}, { shape: old || undefined, replacedAt: Date.now() }) });
          }
          await env.MN.put("pack:" + g, t, { metadata: { sha, at: Date.now(), shape } });
          return json(env, req, { ok: true, game: g, bytes: t.length, sha });
        }
        if (gm && req.method === "GET") {                // 問題データを書き出す（別のサーバーへ移すときなどに使う）
          if (!GAMES[gm[1]]) return fail(env, req, 404, "no_game");
          const t = await env.MN.get("pack:" + gm[1]);
          if (t == null) return fail(env, req, 404, "no_data");
          return new Response(t, { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Disposition": `attachment; filename="${gm[1]}.json"`, ...cors(env, req) } });
        }
        const rm = ap.match(/^pack-restore\/([a-z0-9-]+)$/);
        if (rm && req.method === "POST") {             // 1つ前のパックにもどす（いまのものと入れかえるので、もう一度押すと元にもどる）
          const g = rm[1]; if (!GAMES[g]) return fail(env, req, 404, "no_game");
          const prev = await env.MN.getWithMetadata("packprev:" + g);
          if (!prev || prev.value == null) return fail(env, req, 404, "no_prev");
          const cur = await env.MN.getWithMetadata("pack:" + g);
          const pm = Object.assign({}, prev.metadata || {}); delete pm.replacedAt;
          if (!pm.sha) pm.sha = await sha256hex(prev.value);
          if (cur && cur.value != null) await env.MN.put("packprev:" + g, cur.value, { metadata: Object.assign({}, cur.metadata || {}, { replacedAt: Date.now() }) });
          await env.MN.put("pack:" + g, prev.value, { metadata: Object.assign(pm, { restoredAt: Date.now() }) });
          return json(env, req, { ok: true, game: g, sha: pm.sha });
        }
        if (ap === "pack-hashes" && req.method === "GET") {   // サーバーに入っているパックのハッシュ値（SHA-256）
          const out = {}; let cur;
          do { const l = await env.MN.list({ prefix: "pack:", cursor: cur });
            l.keys.forEach(k => { const g = k.name.slice(5), m = k.metadata || {}; out[g] = { sha: m.sha || null, at: m.at || null, shape: m.shape || null }; });
            cur = l.list_complete ? null : l.cursor; } while (cur);
          cur = undefined;   // 1つ前の版（もどせるもの）
          do { const l = await env.MN.list({ prefix: "packprev:", cursor: cur });
            l.keys.forEach(k => { const g = k.name.slice(9), m = k.metadata || {}; if (out[g]) out[g].prev = { sha: m.sha || null, at: m.at || null, replacedAt: m.replacedAt || null }; });
            cur = l.list_complete ? null : l.cursor; } while (cur);
          // 記録がない（この機能より前に入れた）パックは、?fill=a,b,c で 20 本までその場で計算する
          const fill = (url.searchParams.get("fill") || "").split(",").filter(g => out[g] && !out[g].sha).slice(0, 20);
          for (const g of fill) { const t = await env.MN.get("pack:" + g); if (t != null) { out[g].sha = await sha256hex(t); out[g].computed = true; } }
          return json(env, req, { ok: true, hashes: out });
        }
        if (ap === "notice" && req.method === "GET") {    // いま出ている緊急のお知らせ（管理画面から見る用）
          const n = await env.MN.get("notice");
          return json(env, req, { notice: n ? JSON.parse(n) : null });
        }
        if (ap === "notice" && req.method === "POST") {   // 緊急のお知らせを出す／消す
          const b = await req.json().catch(() => ({}));
          if (b.clear) { await env.MN.delete("notice"); return json(env, req, { ok: true, notice: null }); }
          const text = String(b.text || "").trim().slice(0, 300);
          if (!text) return fail(env, req, 400, "no_text");
          const link = String(b.link || "").trim().slice(0, 300);
          if (link && !/^(https?:\/\/|[a-z0-9_\-\/.]+\.html)/i.test(link)) return fail(env, req, 400, "bad_link");
          const notice = { id: now.toString(36), level: b.level === "red" ? "red" : "yellow", text, link, at: now };
          await env.MN.put("notice", JSON.stringify(notice));
          return json(env, req, { ok: true, notice });
        }
        if (ap === "issue" && req.method === "POST") {   // 手で利用コードを作る（テスト・プレゼント用）
          const b = await req.json().catch(() => ({}));
          if (!PRICES[b.subject] || !PERIODS[b.period]) return fail(env, req, 400, "bad_plan");
          const code = newCode();
          await putRec(env, code, { s: b.subject, p: b.period, created: now, devices: [], note: String(b.note || "").slice(0, 200), manual: true });
          return json(env, req, { code, subject: b.subject, period: b.period });
        }
        if (ap === "messages" && req.method === "GET") {   // お問い合わせの一覧（新しい順）
          const out = []; let cursor;
          do {
            const l = await env.MN.list({ prefix: "msg:", cursor });
            for (const k of l.keys) { const v = await env.MN.get(k.name); if (v) out.push(JSON.parse(v)); }
            cursor = l.list_complete ? null : l.cursor;
          } while (cursor && out.length < 500);
          out.sort((a, b) => b.at - a.at);
          return json(env, req, { messages: out });
        }
        if (ap === "message" && req.method === "POST") {    // 対応ずみにする／もどす／消す
          const b = await req.json().catch(() => ({}));
          const key = "msg:" + String(b.id || "").replace(/[^0-9a-f-]/g, "");
          const v = await env.MN.get(key); if (!v) return fail(env, req, 404, "not_found");
          if (b.delete) { await env.MN.delete(key); return json(env, req, { ok: true, deleted: true }); }
          const m = JSON.parse(v); m.done = !!b.done; await env.MN.put(key, JSON.stringify(m));
          return json(env, req, { ok: true, message: m });
        }
        const cm = ap.match(/^code\/(.+)$/);
        if (cm && req.method === "GET") {                 // 利用コードを調べる
          const code = normCode(decodeURIComponent(cm[1])); const rec = code && (await getRec(env, code));
          return rec ? json(env, req, { code, status: statusOf(rec, now), ...rec }) : fail(env, req, 404, "not_found");
        }
        if ((ap === "revoke" || ap === "reset-devices" || ap === "extend") && req.method === "POST") {
          const b = await req.json().catch(() => ({}));
          const code = normCode(b.code); const rec = code && (await getRec(env, code));
          if (!rec) return fail(env, req, 404, "not_found");
          if (ap === "revoke") rec.revoked = true;          // 使えなくする（返金したときなど）
          if (ap === "reset-devices") rec.devices = [];      // 端末の登録を消す（機種変更など）
          if (ap === "extend") { const d = Number(b.days) || 0; if (rec.exp) rec.exp += d * 864e5; }  // 期間をのばす（おわびなど）
          await putRec(env, code, rec);
          return json(env, req, { code, status: statusOf(rec, now), ...rec });
        }
      }
      return fail(env, req, 404, "not_found");
    } catch (e) {
      return fail(env, req, 500, "server", { message: String(e && e.message || e) });
    }
  },
};

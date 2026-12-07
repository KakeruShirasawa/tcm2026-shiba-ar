/* =========================================================
 * TCM 2026 ARフォトフレーム — 設定ファイル
 * 本番/テストの切替や各種IDはここだけを書き換えます。
 * ========================================================= */
window.TCM_CONFIG = {
  // 'test' | 'production'
  ENV: 'production',

  // 旧GitHub PagesのURLから案内する公開先
  PUBLIC_URL: 'https://tcm2026-shiba-ar.lively-curry-0877.chatgpt.site/',

  // LINE Developers で発行した LIFF ID（未設定ならLINE外の通常ブラウザとして動作）
  LIFF_ID: '2006638734-zJxtu6M7',

  // GAS Webアプリ（/exec）のURL（未設定ならログ送信・写真送信は行わない）
  GAS_URL: '',

  // TCM LINE公式アカウントの友だち追加URL（例: https://lin.ee/xxxxx）
  OA_ADD_FRIEND_URL: '',

  VENUES: [
    {
      id: 'shiba', name: '芝公園', landmark: '東京タワー', icon: '🗼',
      center: { lat: 35.66037, lng: 139.74996 },
      tower: { lat: 35.658581, lng: 139.745433, height: 333, deckHeight: 150 }
    },
    {
      id: 'shintoyosu', name: '新豊洲', landmark: 'クリスマスピラミッド', icon: '✦',
      // 会場案内の地図ピン。ピラミッドそのものの座標には使用しない。
      center: { lat: 35.6482191, lng: 139.7850184 }
    }
  ],

  // 判定パラメータ
  DETECT: {
    headingTolerance: 12,   // 方位の許容誤差（度）
    elevMargin: 10,         // メインデッキから先端までの仰角に加える余裕（度）
    magneticDeclination: -7.7, // 東京付近の磁北は真北の西約7度40分（国土地理院）
    maxPositionError: 75,   // 現在地の許容誤差（m）
    maxHeadingError: 25,    // コンパスが返す精度の上限（度）
    holdSeconds: 0.9,       // この秒数かざし続けると出現
    venueRadius: 250       // 会場を選ぶための距離（m）
  },

  // 文言（Geminiで最終化した文章をここに差し替え）
  COPY: {
    // ---- 文章：Gemini作成（2026/10/06）→ Claudeで文字数・仕様に合わせ微調整 ----
    startLead: '芝公園は東京タワー、新豊洲はクリスマスピラミッド。<br>会場の目印を映して、くしゅまるたちと写真を撮ろう。',
    startButton: 'まほうのカメラを開く',
    startNote: 'カメラ・位置情報・センサーの利用を許可してください。<br>位置情報は会場と目印の方向を判定するために使います。',
    hintSearch: '{landmark}を画面中央に入れてください',
    hintPyramid: 'クリスマスピラミッドの羽根と段を、画面中央に入れてください',
    hintTurnLeft: 'もう少し左をのぞいてみて',
    hintTurnRight: 'もう少し右をのぞいてみて',
    hintUp: 'もっと上を見上げてみて',
    hintDown: 'もう少しカメラを下げてみて',
    hintAlmost: 'あと少し……見つかりそうです！',
    hintFound: '見つけた！冬の仲間と一緒に写真を撮ろう',
    hintFar: '芝公園または新豊洲の会場でお試しください',
    hintLocate: '現在地を確認しています。空が見える場所でお試しください',
    hintLocationPermission: '設定で位置情報の利用を許可して、開き直してください',
    hintNoSensor: '向きを取得できません。設定でモーションセンサーの利用をご確認ください',
    hintCompass: 'コンパスを調整するため、スマートフォンをゆっくり8の字に動かしてください',
    hintRearCamera: '背面カメラに切り替えて{landmark}を探してください',
    toastFound: 'あらわれました！好きな角度で撮影できます',
    resultSaveNote: '画像を長押しするとスマートフォンに保存できます',
    consentLabel: '写真のLINEトークへの送信と、主催者による一定期間の保管に同意します',
    sendButton: 'LINEに送る',
    shareButton: 'シェア・保存する',
    retakeButton: 'もう一度撮る',
    sendOk: 'LINEに写真を届けました！',
    sendNeedFriend: '公式アカウントを友だち追加して写真を受け取ろう',
    sendNeedConsent: '同意にチェックを入れて進んでね',
    shareFallback: '画像を長押しして「写真に追加」を選んでね',
    toastSelfie: '自撮りモード：仲間たちと一緒に写ろう',
    toastBack: '通常カメラにもどりました'
  }
};

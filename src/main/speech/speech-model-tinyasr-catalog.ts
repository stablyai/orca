import type { SpeechModelDownloadFile, SpeechModelManifest } from '#shared/speech/speech-types'

type TinyAsrModel = readonly [
  name: string,
  sizeBytes: number,
  sha256: string,
  /** Absent when the name lists them. */
  languages?: readonly string[]
]

const MODELS_URL =
  'https://huggingface.co/TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models'

// The engine is a WebAssembly file with no access beyond a clock, pinned by commit and hash like the weights.
const TINYASR_ENGINE_FILES: SpeechModelDownloadFile[] = [
  {
    name: 'tinyasr-relaxed.wasm',
    url: 'https://raw.githubusercontent.com/dkaraush/tinyasr/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/web/tinyasr-relaxed.wasm',
    sizeBytes: 881_201,
    sha256: '02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d'
  },
  {
    name: 'silero_vad.onnx.gz',
    url: `${MODELS_URL}/silero_vad.onnx.gz?download=true`,
    sizeBytes: 1_936_861,
    sha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13'
  }
]

// One model per language, except English, which Russian and Ukrainian speakers also get beside theirs.
const TINYASR_MODELS: readonly TinyAsrModel[] = [
  ['en-es-it-pt', 32_201_841, '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20'],
  ['en-ru-uk', 33_400_935, '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53'],
  ['fr-de', 32_274_593, 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226'],
  ['am', 36_730_123, '51a75b6df8bdc1b1d220015c5a9849499dfe63b8e1c59b7e9d4fa5777f6bb827'],
  ['ar', 31_288_180, 'ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3'],
  ['be', 36_771_925, '550c75a2e67f7d9a8f9a294a30d174ea3d4e6823035ce7905581f034c406f744'],
  [
    'bg-sr-hr-bs-sl-mk',
    36_792_910,
    '5a0818f88129b4ca15a6e5684901329a056661d9b8b8025d69ac8bb242d9d189'
  ],
  ['bn', 35_834_382, 'acf676cdf33b97072f83224a5af7af105f1a4d86d7e448b6a4afc5d387cba791'],
  ['el', 35_845_004, 'd3f8672c1908d2bcc34c92ee33b32ea89deea0c0e94559b923d5b4a7f3cc2361'],
  ['fa', 35_815_690, '88dce8f9af55e337f325834222808017fe5764a35e5a8ac52375b4779808e71f'],
  [
    'gu-bn-pa-si-or-as',
    38_290_793,
    '5199fb8981ed019731d7baa1b078043607814b9c10ee76f0ef741a4583d9c83d',
    ['gu', 'pa', 'si', 'or', 'as']
  ],
  ['he', 37_799_563, 'dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365'],
  ['hi-mr-ur', 31_845_582, 'e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed'],
  ['hu-fi-et', 37_774_766, '1a9748a89206e1dd0d34111d36e9c26e6ce81118da9258287601adcaaebca353'],
  ['id-ms', 31_307_736, '5f4dc3a9a59b4ffbac3dfcef3cbd487c1859cb3967f38c1400e7a85230ae7eac'],
  ['ja', 38_764_152, 'a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7'],
  ['ka-hy', 36_813_389, '28977ea8f4dae34968e1bc8f717dc8c34773fdbad97e5991c4fa369e22e5d73b'],
  ['kk-ky', 37_766_858, '9af0bc3bb49824d7c5e02a9f81118b19d5d8984af75479a8ab18e8e0ccc7bd12'],
  ['en-km', 30_127_841, '3c967ecf85208ef859f8610084df306b844f01a82f072aeda1413f960774d590', ['km']],
  ['ko', 37_771_646, '90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0'],
  ['ku', 36_787_158, '142e1985f19571e75761fecd7d40d27d67f6c21090e4245cdebbb28205b08ae8'],
  ['lt-lv', 36_807_639, '908d833e27a77289c20ff114b9567e45836d33eb7b79af037df649906b7d6991'],
  ['mn', 36_715_471, '4ad0c074a4996f2e7de27a96504b5967fb53dc218b1c701c7c7b34d87f50f295'],
  ['my', 35_838_550, 'd0deec7b8c745e5f66424c3b98e745d300b0c5f881372a040216dfcbdffda7ce'],
  [
    'nl-sv-no-da-is-af',
    38_278_216,
    'f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234'
  ],
  ['pl-cs-sk', 31_813_763, '66ecf9a7b787e9dc77e8b1eb56357e38f309101ea8c531825b34961f8da891fd'],
  ['ro-sq', 36_809_390, '3ded1e7a2330cf38ebabbf1521d90f91ab6f3c32fbf01be009910fc190546d91'],
  ['ta-te-kn-ml', 38_749_394, '650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853'],
  ['tg', 36_742_394, '362f72d70df36b7c7dfeb78b440165d2c3035468dcb39eed0997aa371ebe2f69'],
  ['th-lo', 36_804_870, '0293cfe94a3a344c308365e348570427d6436f7bcc737da961d69eedc4c2b7d8'],
  ['tk', 36_778_359, '17c8a03f92f6a80f3d20536fea81b685b8fe801f7b2226c767cf0f27fb27c967'],
  ['tr-az', 31_313_496, '8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78'],
  ['tt-ba', 37_754_681, '3417ec872ce7cd9fff0935534a01d788d05b66d5c3e1b6c84f2b46d020442052'],
  ['uz', 34_192_838, '28593eb4d94907077162a508c3953913e25ee1ae7e1c49888812e86e4a955546'],
  ['vi', 36_794_068, '57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe'],
  ['yue', 39_728_127, '8e7cce5aed5c546930259bb7f0eb5073b72194c2a403775b5b30e00c32fec29e'],
  ['zh', 37_248_428, '533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59']
]

export const TINYASR_SPEECH_MODELS: SpeechModelManifest[] = TINYASR_MODELS.map(
  ([name, modelBytes, sha256, languages = name.split('-')]) => {
    const file = `${name}.tzf.gz`
    const downloadFiles = [
      ...TINYASR_ENGINE_FILES,
      { name: file, url: `${MODELS_URL}/${file}?download=true`, sizeBytes: modelBytes, sha256 }
    ]
    return {
      id: `tinyasr-${name}`,
      label: `TinyASR ${languages.join('/').toUpperCase()}`,
      type: 'tinyasr',
      provider: 'local',
      language: languages.length === 1 ? languages[0] : 'multilingual',
      languages,
      dictationLanguages: languages,
      languageSpecific: true,
      downloadFiles,
      files: downloadFiles.map((download) => download.name),
      sizeBytes: downloadFiles.reduce((total, { sizeBytes }) => total + sizeBytes, 0),
      licence: 'Apache-2.0',
      sampleRate: 16000,
      streaming: true
    }
  }
)

import type { SpeechModelErrorRate } from '../../shared/speech/speech-types'

type Measured = readonly [language: string, percent: number, measuredOn: string]

const LIBRISPEECH_CLIPS = 73
const FLEURS_CLIPS = 5
const CHARACTER_SCORED = new Set(['ja', 'ko', 'zh'])

// Orca's speech bench: the catalog's pinned GGUF files with Metal, one run per clip; streaming models
// streamed. English: the 73 clips of hf-internal-testing/librispeech_asr_dummy, transcribe-cpp 0.6.0
// (M4 Pro), scored after whisper_normalizer 1.0.1's EnglishTextNormalizer (the Open ASR Leaderboard's
// basis), so "Mr." matches "mister". Other languages: FLEURS dev (5 clips each, so rough), transcribe-cpp
// 0.4.1 (M4 Max) unless noted. Each clip's language was sent the way Orca sends it; Parakeet ignores it.
const MEASURED = {
  'parakeet-tdt-0.6b-v3-int8': [
    ['en', 3.4, '2026-12-08'],
    ['de', 2.2, '2026-11-06'],
    ['es', 1.7, '2026-11-06'],
    ['fr', 8.3, '2026-11-09'],
    ['pt', 11.3, '2026-11-09'],
    ['ru', 3.4, '2026-11-06']
  ],
  // Streamed, as dictation decodes it.
  'parakeet-unified-en-0.6b': [['en', 2.3, '2026-12-08']],
  'parakeet-tdt-0.6b-v2-int8': [['en', 2.4, '2026-12-08']],
  'whisper-tiny': [
    ['en', 11.6, '2026-12-08'],
    ['de', 10, '2026-11-09'],
    ['es', 13.6, '2026-11-09'],
    ['fr', 52.3, '2026-11-09'],
    ['ja', 69.3, '2026-11-09'],
    ['ko', 24.9, '2026-11-09'],
    ['pt', 31.1, '2026-11-09'],
    ['ru', 38.2, '2026-11-09'],
    ['tr', 49.5, '2026-11-09'],
    ['zh', 47.5, '2026-11-09']
  ],
  'whisper-large-v3-turbo': [
    ['en', 3.4, '2026-12-08'],
    ['de', 1.1, '2026-11-09'],
    ['es', 1.7, '2026-11-09'],
    ['fr', 5.3, '2026-11-09'],
    ['ja', 7.4, '2026-11-09'],
    ['ko', 2.6, '2026-11-09'],
    ['pt', 8.5, '2026-11-09'],
    ['ru', 3.4, '2026-11-09'],
    ['tr', 7.7, '2026-11-09'],
    ['zh', 9.4, '2026-11-09']
  ],
  'sense-voice-zh-en-ja-ko-yue': [
    ['en', 5.6, '2026-12-08'],
    ['ja', 10.7, '2026-11-09'],
    ['ko', 10, '2026-11-09'],
    ['zh', 12.9, '2026-11-09']
  ],
  'nemotron-3.5-asr-streaming-0.6b': [
    ['en', 5, '2026-12-08'],
    ['de', 5.6, '2026-11-09'],
    ['es', 2.5, '2026-11-09'],
    ['fr', 9.8, '2026-11-09'],
    ['ja', 17.2, '2026-11-09'],
    ['ko', 11.8, '2026-11-09'],
    ['pt', 13.2, '2026-11-09'],
    ['ru', 14.6, '2026-11-09'],
    ['tr', 14.3, '2026-11-09'],
    ['zh', 17.3, '2026-11-09']
  ],
  // Cohere's FLEURS rows: transcribe-cpp 0.6.0 (M4 Pro); fr and pt only, where reruns reproduced the rows above.
  'cohere-transcribe-2.0': [
    ['en', 2.8, '2026-12-08'],
    ['fr', 3.8, '2026-12-08'],
    ['pt', 4.7, '2026-12-08']
  ],
  'cohere-transcribe-2.0-nano': [
    ['en', 2.8, '2026-12-08'],
    ['fr', 5.3, '2026-12-08'],
    ['pt', 9.4, '2026-12-08']
  ]
} satisfies Record<string, readonly Measured[]>

export function getSpeechModelErrorRates(modelId: keyof typeof MEASURED): {
  errorRates: SpeechModelErrorRate[]
} {
  return {
    errorRates: MEASURED[modelId].map(([language, percent, measuredOn]) => ({
      language,
      percent,
      metric: CHARACTER_SCORED.has(language) ? 'cer' : 'wer',
      test: language === 'en' ? 'librispeech' : 'fleurs',
      clips: language === 'en' ? LIBRISPEECH_CLIPS : FLEURS_CLIPS,
      measuredOn
    }))
  }
}

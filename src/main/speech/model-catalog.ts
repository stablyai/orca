import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { suggestSpeechModel } from '#shared/speech/models/speech-model-suggestion'
import type { SpeechModelManifest, VoiceSettings } from '../../shared/speech/speech-types'
import {
  DICTATION_LANGUAGES,
  NEMOTRON_DICTATION_LANGUAGES,
  PARAKEET_V3_LANGUAGES,
  SENSE_VOICE_DICTATION_LANGUAGES,
  WHISPER_LANGUAGES
} from '../../shared/speech/models/dictation-language'
import { getSpeechModelDownloadMetadata } from './model-download-catalog'
import { getGgufSpeechModelDownload } from './speech-model-gguf-downloads'
import { getSpeechModelErrorRates } from './speech-model-error-rates'

type CompleteSpeechModelManifest = {
  [K in keyof Required<SpeechModelManifest>]: SpeechModelManifest[K]
}

type LocalDownloadMetadata = {
  downloadFiles: SpeechModelManifest['downloadFiles']
  files: SpeechModelManifest['files']
  sizeBytes: SpeechModelManifest['sizeBytes']
}

type LocalModelBase = Omit<
  SpeechModelManifest,
  'provider' | 'downloadFiles' | 'files' | 'sizeBytes' | 'legacyDownloadFiles' | 'errorRates'
>

type CloudModelBase = Omit<
  SpeechModelManifest,
  'downloadFiles' | 'files' | 'sizeBytes' | 'legacyDownloadFiles' | 'errorRates'
>

function localSpeechModel(
  base: LocalModelBase,
  download: LocalDownloadMetadata,
  legacyId?: Parameters<typeof getSpeechModelDownloadMetadata>[0],
  errorRateId?: Parameters<typeof getSpeechModelErrorRates>[0]
): SpeechModelManifest {
  const manifest: CompleteSpeechModelManifest = {
    id: base.id,
    label: base.label,
    type: base.type,
    provider: 'local',
    language: base.language,
    downloadFiles: download.downloadFiles,
    files: download.files,
    sizeBytes: download.sizeBytes,
    legacyDownloadFiles: legacyId
      ? getSpeechModelDownloadMetadata(legacyId).downloadFiles
      : undefined,
    languages: base.languages,
    dictationLanguages: base.dictationLanguages,
    errorRates: errorRateId ? getSpeechModelErrorRates(errorRateId).errorRates : undefined,
    licence: base.licence,
    sampleRate: base.sampleRate,
    streaming: base.streaming,
    recommended: base.recommended,
    hiddenByDefault: base.hiddenByDefault,
    replacedBy: base.replacedBy,
    suggestedFor: base.suggestedFor
  }
  return manifest
}

function cloudSpeechModel(base: CloudModelBase): SpeechModelManifest {
  const manifest: CompleteSpeechModelManifest = {
    id: base.id,
    label: base.label,
    type: base.type,
    provider: base.provider,
    language: base.language,
    downloadFiles: undefined,
    files: undefined,
    sizeBytes: undefined,
    legacyDownloadFiles: undefined,
    languages: base.languages,
    dictationLanguages: base.dictationLanguages,
    errorRates: undefined,
    licence: base.licence,
    sampleRate: base.sampleRate,
    streaming: base.streaming,
    recommended: base.recommended,
    hiddenByDefault: base.hiddenByDefault,
    replacedBy: base.replacedBy,
    suggestedFor: base.suggestedFor
  }
  return manifest
}

const qwenLanguages =
  'zh en yue ar de fr es pt id it ko ru th vi ja tr hi ms nl sv da fi pl cs fil fa el ro hu mk'.split(
    ' '
  )

export const SPEECH_MODEL_CATALOG: SpeechModelManifest[] = [
  localSpeechModel(
    {
      id: 'parakeet-tdt-0.6b-v3-int8',
      label: 'Parakeet TDT v3',
      type: 'transducer',
      language: 'multilingual',
      languages: PARAKEET_V3_LANGUAGES,
      licence: 'CC-BY-4.0',
      sampleRate: 16000,
      streaming: false,
      recommended: true
    },
    getGgufSpeechModelDownload('parakeet-tdt-0.6b-v3-int8'),
    'parakeet-tdt-0.6b-v3-int8',
    'parakeet-tdt-0.6b-v3-int8'
  ),
  localSpeechModel(
    {
      id: 'parakeet-unified-en-0.6b',
      label: 'Parakeet Unified EN',
      type: 'transducer',
      language: 'en',
      languages: ['en'],
      licence: 'NVIDIA Open Model License',
      sampleRate: 16000,
      streaming: true
    },
    getGgufSpeechModelDownload('parakeet-unified-en-0.6b'),
    undefined,
    'parakeet-unified-en-0.6b'
  ),
  localSpeechModel(
    {
      id: 'parakeet-tdt-0.6b-v2-int8',
      label: 'Parakeet TDT v2',
      hiddenByDefault: true,
      type: 'transducer',
      language: 'en',
      languages: ['en'],
      licence: 'CC-BY-4.0',
      sampleRate: 16000,
      streaming: false
    },
    getGgufSpeechModelDownload('parakeet-tdt-0.6b-v2-int8'),
    'parakeet-tdt-0.6b-v2-int8',
    'parakeet-tdt-0.6b-v2-int8'
  ),
  localSpeechModel(
    {
      id: 'zipformer-bilingual-zh-en',
      label: 'Zipformer Bilingual',
      type: 'transducer',
      language: 'zh-en',
      languages: ['zh', 'en'],
      sampleRate: 16000,
      streaming: true,
      // transcribe-cpp has no zipformer; SenseVoice covers Chinese and English.
      replacedBy: 'sense-voice-zh-en-ja-ko-yue'
    },
    getSpeechModelDownloadMetadata('zipformer-bilingual-zh-en')
  ),
  localSpeechModel(
    {
      id: 'paraformer-bilingual-zh-en',
      label: 'Paraformer Bilingual',
      type: 'paraformer',
      language: 'zh-en',
      languages: ['zh', 'en'],
      sampleRate: 16000,
      streaming: true,
      // transcribe-cpp has no paraformer; SenseVoice covers Chinese and English.
      replacedBy: 'sense-voice-zh-en-ja-ko-yue'
    },
    getSpeechModelDownloadMetadata('paraformer-bilingual-zh-en')
  ),
  localSpeechModel(
    {
      id: 'zipformer-streaming-en-20m',
      label: 'Zipformer Streaming EN',
      type: 'transducer',
      language: 'en',
      languages: ['en'],
      sampleRate: 16000,
      streaming: true,
      // The model itself loses the first words of every utterance.
      replacedBy: 'parakeet-tdt-0.6b-v2-int8'
    },
    getSpeechModelDownloadMetadata('zipformer-streaming-en-20m')
  ),
  localSpeechModel(
    {
      id: 'zipformer-streaming-zh-14m',
      label: 'Zipformer Streaming ZH',
      type: 'transducer',
      language: 'zh',
      languages: ['zh'],
      sampleRate: 16000,
      streaming: true,
      // transcribe-cpp has no zipformer; SenseVoice beat Nemotron 3.5 on Korean and Chinese.
      replacedBy: 'sense-voice-zh-en-ja-ko-yue'
    },
    getSpeechModelDownloadMetadata('zipformer-streaming-zh-14m')
  ),
  localSpeechModel(
    {
      id: 'zipformer-streaming-korean',
      label: 'Zipformer Streaming KO',
      type: 'transducer',
      language: 'ko',
      languages: ['ko'],
      sampleRate: 16000,
      streaming: true,
      // transcribe-cpp has no zipformer; SenseVoice beat Nemotron 3.5 on Korean and Chinese.
      replacedBy: 'sense-voice-zh-en-ja-ko-yue'
    },
    getSpeechModelDownloadMetadata('zipformer-streaming-korean')
  ),
  localSpeechModel(
    {
      id: 'parakeet-tdt-ctc-0.6b-ja-int8',
      label: 'Parakeet TDT-CTC JA',
      type: 'nemo-ctc',
      language: 'ja',
      languages: ['ja'],
      sampleRate: 16000,
      streaming: false,
      // No GGUF conversion exists; SenseVoice covers Japanese.
      replacedBy: 'sense-voice-zh-en-ja-ko-yue'
    },
    getSpeechModelDownloadMetadata('parakeet-tdt-ctc-0.6b-ja-int8')
  ),
  localSpeechModel(
    {
      id: 'qwen3-asr-0.6b',
      label: 'Qwen3-ASR 0.6B',
      type: 'qwen3-asr',
      language: 'multilingual',
      languages: qwenLanguages,
      dictationLanguages: qwenLanguages,
      licence: 'Apache-2.0',
      sampleRate: 16000,
      streaming: false
    },
    getGgufSpeechModelDownload('qwen3-asr-0.6b')
  ),
  localSpeechModel(
    {
      id: 'whisper-tiny',
      label: 'Whisper Tiny',
      type: 'whisper',
      language: 'multilingual',
      dictationLanguages: DICTATION_LANGUAGES,
      languages: WHISPER_LANGUAGES,
      licence: 'Apache-2.0',
      sampleRate: 16000,
      streaming: false
    },
    getGgufSpeechModelDownload('whisper-tiny'),
    'whisper-tiny',
    'whisper-tiny'
  ),
  localSpeechModel(
    {
      id: 'whisper-large-v3-turbo',
      label: 'Whisper Large v3 Turbo',
      type: 'whisper',
      language: 'multilingual',
      dictationLanguages: DICTATION_LANGUAGES,
      languages: [...WHISPER_LANGUAGES, 'yue'],
      licence: 'MIT',
      sampleRate: 16000,
      streaming: false
    },
    getGgufSpeechModelDownload('whisper-large-v3-turbo'),
    undefined,
    'whisper-large-v3-turbo'
  ),
  localSpeechModel(
    {
      id: 'sense-voice-zh-en-ja-ko-yue',
      label: 'SenseVoice',
      type: 'senseVoice',
      language: 'multilingual',
      dictationLanguages: SENSE_VOICE_DICTATION_LANGUAGES,
      languages: SENSE_VOICE_DICTATION_LANGUAGES,
      licence: 'FunASR Model License',
      sampleRate: 16000,
      streaming: false
    },
    getGgufSpeechModelDownload('sense-voice-zh-en-ja-ko-yue'),
    'sense-voice-zh-en-ja-ko-yue',
    'sense-voice-zh-en-ja-ko-yue'
  ),
  localSpeechModel(
    {
      id: 'nemotron-3.5-asr-streaming-0.6b',
      label: 'Nemotron 3.5',
      type: 'transducer',
      language: 'multilingual',
      dictationLanguages: NEMOTRON_DICTATION_LANGUAGES,
      languages: NEMOTRON_DICTATION_LANGUAGES,
      licence: 'OpenMDW-1.1',
      sampleRate: 16000,
      streaming: true
    },
    getGgufSpeechModelDownload('nemotron-3.5-asr-streaming-0.6b'),
    undefined,
    'nemotron-3.5-asr-streaming-0.6b'
  ),
  cloudSpeechModel({
    id: 'openai-gpt-transcribe',
    label: 'GPT Transcribe',
    type: 'openai',
    provider: 'openai',
    language: 'multilingual',
    dictationLanguages: DICTATION_LANGUAGES,
    languages: DICTATION_LANGUAGES,
    sampleRate: 16000,
    streaming: false
  }),
  cloudSpeechModel({
    id: 'openai-compatible',
    label: 'OpenAI-compatible',
    type: 'openai',
    provider: 'openai-compatible',
    language: 'multilingual',
    dictationLanguages: DICTATION_LANGUAGES,
    languages: DICTATION_LANGUAGES,
    sampleRate: 16000,
    streaming: false
  }),
  cloudSpeechModel({
    id: 'openai-gpt-4o-mini-transcribe',
    label: 'GPT-4o mini Transcribe',
    type: 'openai',
    provider: 'openai',
    language: 'multilingual',
    dictationLanguages: DICTATION_LANGUAGES,
    languages: DICTATION_LANGUAGES,
    sampleRate: 16000,
    streaming: false,
    // OpenAI shuts the gpt-4o transcribe models down on 2027-02-26.
    replacedBy: 'openai-gpt-transcribe'
  }),
  cloudSpeechModel({
    id: 'openai-gpt-4o-transcribe',
    label: 'GPT-4o Transcribe',
    type: 'openai',
    provider: 'openai',
    language: 'multilingual',
    dictationLanguages: DICTATION_LANGUAGES,
    languages: DICTATION_LANGUAGES,
    sampleRate: 16000,
    streaming: false,
    replacedBy: 'openai-gpt-transcribe'
  })
]

export async function suggestHostSpeechModel(
  catalog: readonly SpeechModelManifest[],
  { voice, uiLanguage }: { voice?: VoiceSettings; uiLanguage?: string },
  hasGpu: () => Promise<boolean>,
  clientLocale?: string
): Promise<SpeechModelManifest | undefined> {
  const preferred = hasAppEnvironment()
    ? (getAppEnvironment().getPreferredSystemLanguages?.() ?? [])
    : []
  const languages = clientLocale ? [clientLocale, ...preferred] : preferred
  const locales = languages.length ? languages : [Intl.DateTimeFormat().resolvedOptions().locale]
  const dictationLanguage = voice?.dictationLanguage
  const cpu = suggestSpeechModel(catalog, locales, {
    uiLanguage,
    dictationLanguage,
    favorAccuracy: false
  })
  if (!cpu || voice?.speechGpu === 'off') {
    return cpu
  }
  const gpu = suggestSpeechModel(catalog, locales, {
    uiLanguage,
    dictationLanguage,
    favorAccuracy: true
  })
  return gpu && gpu !== cpu && (await hasGpu()) ? gpu : cpu
}

export function getCatalogModel(id: string): SpeechModelManifest | undefined {
  return SPEECH_MODEL_CATALOG.find((m) => m.id === id)
}

export function isLocalSpeechModel(manifest: SpeechModelManifest): boolean {
  return manifest.provider === 'local'
}

export function replaceRetiredSpeechModelId(id: string): string {
  return getCatalogModel(id)?.replacedBy ?? id
}

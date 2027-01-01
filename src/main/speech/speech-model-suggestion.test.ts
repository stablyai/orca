import { describe, expect, it } from 'vitest'
import { suggestSpeechModel } from '#shared/speech/models/speech-model-suggestion'
import { getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import { SPEECH_MODEL_CATALOG, suggestHostSpeechModel } from './model-catalog'

function pick(preferredLanguages: string[], gpu: boolean, extra = {}) {
  return suggestSpeechModel(SPEECH_MODEL_CATALOG, preferredLanguages, {
    favorAccuracy: gpu,
    ...extra
  })?.id
}

describe('local speech suggestions', () => {
  it('reserves the English streaming model for English on hardware acceleration', () => {
    expect(suggestSpeechModel(SPEECH_MODEL_CATALOG, 'ja', { favorAccuracy: false })?.id).toBe(
      'qwen3-asr-0.6b'
    )
    expect(pick(['en-GB', 'EN_us'], true)).toBe('parakeet-unified-en-0.6b')
    expect(pick(['en-US'], false)).toBe('cohere-transcribe-2.0-nano')
    expect(pick(['en', 'uk-UA', 'fr'], true)).toBe('parakeet-tdt-0.6b-v3-int8')
    expect(pick(['de', 'en'], false)).toBe('cohere-transcribe-2.0-nano')
  })

  it('includes secondary preferences and the app language in automatic detection', () => {
    for (const tag of ['zh-Hant', 'yue-HK', 'ja', 'ko', 'th', 'id', 'ms', 'vi', 'tr', 'hi']) {
      expect(pick(['en-US', tag], true, { dictationLanguage: 'auto' })).toBe('qwen3-asr-0.6b')
      expect(pick([tag, 'en-US'], false)).toBe('qwen3-asr-0.6b')
    }
    expect(pick(['en'], true, { uiLanguage: 'zh-Hant' })).toBe('qwen3-asr-0.6b')
    expect(pick(['en'], true, { uiLanguage: 'system' })).toBe('parakeet-unified-en-0.6b')
  })

  it('checks the full language set before recommending a specialized model', () => {
    for (const gpu of [false, true]) {
      expect(pick(['uk-UA', 'zh-CN'], gpu)).toBe('whisper-large-v3-turbo')
      expect(pick(['en-US', 'zh-CN'], gpu)).toBe('qwen3-asr-0.6b')
      expect(pick(['en-US', 'es-ES'], gpu)).toBe('cohere-transcribe-2.0-nano')
    }
    expect(pick(['th-TH', 'ar-SA'], false)).toBe('whisper-large-v3-turbo')
  })

  it('preserves the primary language if no model covers the combination', () => {
    expect(pick(['fil-PH', 'uk-UA'], true)).toBe('qwen3-asr-0.6b')
    expect(pick(['uk-UA', 'fil-PH'], false)).toBe('parakeet-tdt-0.6b-v3-int8')
  })

  it('honors explicit dictation languages before OS and app languages', () => {
    expect(pick(['en', 'ja'], true, { dictationLanguage: 'fr' })).toBe('cohere-transcribe-2.0-nano')
    expect(pick(['en'], false, { dictationLanguage: 'zh-Hant' })).toBe('qwen3-asr-0.6b')
    expect(pick(['en', 'ja'], true, { dictationLanguage: 'en' })).toBe('cohere-transcribe-2.0-nano')
  })

  it('uses CPU Arabic support and routes other languages to Turbo', () => {
    expect(pick(['en', 'ar-EG'], false)).toBe('nemotron-3.5-asr-streaming-0.6b')
    expect(pick(['ar'], true)).toBe('whisper-large-v3-turbo')
    expect(pick(['en', 'sw'], true)).toBe('whisper-large-v3-turbo')
    expect(pick(['bn'], false)).toBe('whisper-large-v3-turbo')
  })

  it('does not consult native drivers when disabled or irrelevant', async () => {
    const voice = getDefaultVoiceSettings()
    const unavailable = async (): Promise<boolean> => {
      throw new Error('No GPU access')
    }
    voice.dictationLanguage = 'ja'
    expect((await suggestHostSpeechModel(SPEECH_MODEL_CATALOG, { voice }, unavailable))?.id).toBe(
      'qwen3-asr-0.6b'
    )
    voice.dictationLanguage = 'en'
    voice.speechGpu = 'off'
    expect((await suggestHostSpeechModel(SPEECH_MODEL_CATALOG, { voice }, unavailable))?.id).toBe(
      'cohere-transcribe-2.0-nano'
    )
  })

  it('preserves existing local selections outside the suggested set', () => {
    for (const selectedModelId of ['whisper-tiny', 'parakeet-tdt-0.6b-v2-int8']) {
      expect(pick(['ja'], false, { selectedModelId })).toBe(selectedModelId)
    }
  })
})

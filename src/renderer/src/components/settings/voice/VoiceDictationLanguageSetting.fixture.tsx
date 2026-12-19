import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultVoiceSettings } from '../../../../../shared/orca-profiles/constants'
import {
  DICTATION_LANGUAGES,
  SENSE_VOICE_DICTATION_LANGUAGES
} from '../../../../../shared/speech/models/dictation-language'
import type {
  SpeechModelManifest,
  SpeechModelType
} from '../../../../../shared/speech/speech-types'
import { VoiceDictationLanguageSetting } from './VoiceDictationLanguageSetting'

function model(
  label: string,
  type: SpeechModelType,
  dictationLanguages?: readonly string[]
): SpeechModelManifest {
  return {
    id: label,
    label,
    type,
    provider: 'local',
    language: 'multilingual',
    languages: dictationLanguages ?? ['en'],
    sampleRate: 16000,
    streaming: false,
    dictationLanguages
  }
}

function render(
  dictationLanguage: string,
  selectedModel: SpeechModelManifest | undefined
): () => React.JSX.Element {
  return () => (
    <VoiceDictationLanguageSetting
      voiceSettings={{ ...getDefaultVoiceSettings(), enabled: true, dictationLanguage }}
      selectedModel={selectedModel}
      onUpdateVoiceSettings={() => {}}
    />
  )
}

export const whisperKorean = defineFixture({
  width: 640,
  render: render('ko', model('Whisper Tiny', 'whisper', DICTATION_LANGUAGES))
})

export const whisperMenu = defineFixture({
  ...whisperKorean,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click()
  }
})

export const senseVoiceFrench = defineFixture({
  width: 640,
  render: render('fr', model('SenseVoice', 'senseVoice', SENSE_VOICE_DICTATION_LANGUAGES))
})

export const parakeetIgnores = defineFixture({
  width: 640,
  render: render('ko', model('Parakeet TDT v3', 'transducer'))
})

export const whisperTraditionalChinese = defineFixture({
  width: 640,
  render: render('zh-Hant', model('Whisper Tiny', 'whisper', DICTATION_LANGUAGES))
})

export const whisperChineseSearch = defineFixture({
  width: 640,
  render: render('zh', model('Whisper Tiny', 'whisper', DICTATION_LANGUAGES)),
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const input = frame.ownerDocument.querySelector<HTMLInputElement>('[cmdk-input]')
    if (input) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'chin')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }
})

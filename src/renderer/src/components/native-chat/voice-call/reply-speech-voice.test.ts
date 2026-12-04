import { describe, expect, it } from 'vitest'
import {
  automaticSpeechVoice,
  resolveReplySpeech,
  speechVoicesForPicker,
  type SpeechVoiceInfo
} from './reply-speech-voice'

function voice(
  name: string,
  lang = 'en-US',
  extra: Partial<SpeechVoiceInfo> = {}
): SpeechVoiceInfo {
  return { name, voiceURI: name, lang, default: false, localService: true, ...extra }
}

// The order macOS reports them on a Mac with no downloaded voices: Albert, a joke voice, comes second.
const MAC_VOICES = [
  voice('Samantha', 'en-US', { default: true }),
  voice('Albert'),
  voice('Eddy (English (US))'),
  voice('Zarvox'),
  voice('Amélie', 'fr-CA')
]

describe('automaticSpeechVoice', () => {
  it('prefers Premium, then Enhanced, then the system default', () => {
    const enhanced = voice('Zoe', 'en-US', { voiceURI: 'com.apple.voice.enhanced.en-US.Zoe' })
    const premium = voice('Ava (Premium)')
    expect(automaticSpeechVoice(MAC_VOICES, 'en')?.name).toBe('Samantha')
    expect(automaticSpeechVoice([...MAC_VOICES, enhanced], 'en-US')).toBe(enhanced)
    expect(automaticSpeechVoice([...MAC_VOICES, enhanced, premium], 'en-US')).toBe(premium)
  })

  it('never picks a novelty voice, even the default or the only one for the language', () => {
    const voices = [voice('Albert', 'en-US', { default: true }), voice('Thomas', 'fr-FR')]
    expect(automaticSpeechVoice(voices, 'en')?.name).toBe('Thomas')
    expect(automaticSpeechVoice([voice('Albert'), voice('Zarvox')], 'en')).toBeNull()
  })
})

it('lists novelty voices last in the picker', () => {
  expect(speechVoicesForPicker(MAC_VOICES).map((v) => v.name)).toEqual([
    'Samantha',
    'Amélie',
    'Eddy (English (US))',
    'Albert',
    'Zarvox'
  ])
})

describe('resolveReplySpeech', () => {
  it('honours a saved voice and speed, falling back to Automatic when the voice is gone', () => {
    const saved = { callReplyVoice: 'Albert', callReplyRate: 1.25 }
    expect(resolveReplySpeech(MAC_VOICES, saved, 'en')).toEqual({
      voice: MAC_VOICES[1],
      rate: 1.25
    })
    expect(resolveReplySpeech(MAC_VOICES, { callReplyVoice: 'Gone' }, 'en').voice?.name).toBe(
      'Samantha'
    )
  })

  it('speaks in the dictation language, or the app language when dictation detects it', () => {
    expect(resolveReplySpeech(MAC_VOICES, { dictationLanguage: 'fr' }, 'en').voice?.name).toBe(
      'Amélie'
    )
    expect(resolveReplySpeech(MAC_VOICES, { dictationLanguage: 'auto' }, 'fr').voice?.name).toBe(
      'Amélie'
    )
  })
})

import { describe, expect, it } from 'vitest'
import {
  automaticSpeechVoice,
  hasNaturalSpeechVoice,
  resolveReplySpeech,
  speechVoiceQuality,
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

// The order macOS reports them on a Mac with no downloaded voices.
const MAC_VOICES = [
  voice('Samantha', 'en-US', { default: true }),
  voice('Albert'),
  voice('Bad News'),
  voice('Eddy (English (US))'),
  voice('Daniel', 'en-GB'),
  voice('Zarvox'),
  voice('Amélie', 'fr-CA')
]

describe('speechVoiceQuality', () => {
  it('sorts voices into quality tiers by name', () => {
    expect(speechVoiceQuality(voice('Ava (Premium)'))).toBe('premium')
    expect(
      speechVoiceQuality(voice('Zoe', 'en-US', { voiceURI: 'com.apple.voice.enhanced.en-US.Zoe' }))
    ).toBe('enhanced')
    expect(speechVoiceQuality(voice('Samantha'))).toBe('standard')
    expect(speechVoiceQuality(voice('Grandma (English (UK))'))).toBe('eloquence')
    for (const name of ['Albert', 'Bad News', 'Whisper', 'Fred', 'Kathy', 'Junior', 'Ralph']) {
      expect(speechVoiceQuality(voice(name))).toBe('novelty')
    }
  })
})

describe('automaticSpeechVoice', () => {
  it('picks the system default for the language when nothing better is installed', () => {
    expect(automaticSpeechVoice(MAC_VOICES, 'en')?.name).toBe('Samantha')
  })

  it('prefers Premium, then Enhanced, over the default', () => {
    const enhanced = voice('Zoe (Enhanced)')
    const premium = voice('Ava (Premium)')
    expect(automaticSpeechVoice([...MAC_VOICES, enhanced], 'en-US')).toBe(enhanced)
    expect(automaticSpeechVoice([...MAC_VOICES, enhanced, premium], 'en-US')).toBe(premium)
  })

  it('never picks a novelty voice, even when it is all the language has', () => {
    const voices = [
      voice('Albert', 'en-US', { default: true }),
      voice('Whisper'),
      voice('Thomas', 'fr-FR')
    ]
    expect(automaticSpeechVoice(voices, 'en')?.name).toBe('Thomas')
    expect(automaticSpeechVoice([voice('Albert'), voice('Zarvox')], 'en')).toBeNull()
  })

  it('ranks a standard voice above an Eloquence one', () => {
    expect(
      automaticSpeechVoice([voice('Eddy (English (US))'), voice('Daniel', 'en-GB')], 'en')?.name
    ).toBe('Daniel')
  })
})

describe('speechVoicesForPicker', () => {
  it('lists novelty voices last', () => {
    const names = speechVoicesForPicker(MAC_VOICES).map((v) => v.name)
    expect(names.slice(-3)).toEqual(['Albert', 'Bad News', 'Zarvox'])
    expect(names[0]).toBe('Samantha')
  })
})

describe('hasNaturalSpeechVoice', () => {
  it('is true only with a Premium or Enhanced voice in the language', () => {
    expect(hasNaturalSpeechVoice(MAC_VOICES, 'en')).toBe(false)
    expect(hasNaturalSpeechVoice([...MAC_VOICES, voice('Ava (Premium)')], 'en-US')).toBe(true)
    expect(hasNaturalSpeechVoice([voice('Thomas (Enhanced)', 'fr-FR')], 'en')).toBe(false)
  })
})

describe('resolveReplySpeech', () => {
  it('uses Automatic at 1x when nothing is saved', () => {
    const { voice: picked, rate } = resolveReplySpeech(MAC_VOICES, undefined, 'en')
    expect(picked?.name).toBe('Samantha')
    expect(rate).toBe(1)
  })

  it('honours a saved voice and speed, even a novelty voice', () => {
    const resolved = resolveReplySpeech(
      MAC_VOICES,
      { callReplyVoice: 'Albert', callReplyRate: 1.25, dictationLanguage: 'auto' },
      'en'
    )
    expect(resolved.voice?.name).toBe('Albert')
    expect(resolved.rate).toBe(1.25)
  })

  it('falls back to Automatic when the saved voice is no longer installed', () => {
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

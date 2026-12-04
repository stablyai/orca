import type { VoiceSettings } from '../../../../../shared/speech/speech-types'

/** The parts of a SpeechSynthesisVoice that choosing one reads. */
export type SpeechVoiceInfo = Pick<
  SpeechSynthesisVoice,
  'name' | 'voiceURI' | 'lang' | 'default' | 'localService'
>

/** Best first: macOS downloads Premium and Enhanced voices; Eloquence voices sound robotic; novelty voices are jokes. */
export type SpeechVoiceQuality = 'premium' | 'enhanced' | 'standard' | 'eloquence' | 'novelty'

const QUALITY_RANK: Record<SpeechVoiceQuality, number> = {
  premium: 0,
  enhanced: 1,
  standard: 2,
  eloquence: 3,
  novelty: 4
}

// macOS's sound-effect and character voices, by name without the "(Language (Region))" suffix.
const NOVELTY_NAMES = new Set([
  'albert',
  'bad news',
  'bahh',
  'bells',
  'boing',
  'bubbles',
  'cellos',
  'deranged',
  'fred',
  'good news',
  'hysterical',
  'jester',
  'junior',
  'kathy',
  'organ',
  'pipe organ',
  'princess',
  'ralph',
  'superstar',
  'trinoids',
  'whisper',
  'wobble',
  'zarvox'
])

// The Eloquence voices macOS adds in every language.
const ELOQUENCE_NAMES = new Set([
  'eddy',
  'flo',
  'grandma',
  'grandpa',
  'reed',
  'rocko',
  'sandy',
  'shelley'
])

export const DEFAULT_REPLY_SPEECH_RATE = 1

function baseName(voice: SpeechVoiceInfo): string {
  return voice.name
    .replace(/\s*\(.*\)\s*$/, '')
    .trim()
    .toLowerCase()
}

export function speechVoiceQuality(voice: SpeechVoiceInfo): SpeechVoiceQuality {
  const label = `${voice.name} ${voice.voiceURI}`.toLowerCase()
  if (label.includes('premium')) {
    return 'premium'
  }
  if (label.includes('enhanced')) {
    return 'enhanced'
  }
  const name = baseName(voice)
  if (NOVELTY_NAMES.has(name)) {
    return 'novelty'
  }
  return ELOQUENCE_NAMES.has(name) ? 'eloquence' : 'standard'
}

function languageOf(voice: SpeechVoiceInfo): string {
  return voice.lang.toLowerCase().split(/[-_]/)[0] ?? ''
}

function byQuality<T extends SpeechVoiceInfo>(voices: readonly T[]): T[] {
  return voices
    .map((voice, order) => ({ voice, order }))
    .sort(
      (a, b) =>
        QUALITY_RANK[speechVoiceQuality(a.voice)] - QUALITY_RANK[speechVoiceQuality(b.voice)] ||
        Number(b.voice.default) - Number(a.voice.default) ||
        Number(b.voice.localService) - Number(a.voice.localService) ||
        a.order - b.order
    )
    .map(({ voice }) => voice)
}

/**
 * The voice Automatic reads with: the best non-novelty voice for `language` (Premium, then Enhanced,
 * then the system default), else the best non-novelty voice in any language. Null leaves the system's.
 */
export function automaticSpeechVoice<T extends SpeechVoiceInfo>(
  voices: readonly T[],
  language: string
): T | null {
  const usable = voices.filter((voice) => speechVoiceQuality(voice) !== 'novelty')
  const code = language.toLowerCase().split(/[-_]/)[0]
  const forLanguage = usable.filter((voice) => languageOf(voice) === code)
  return byQuality(forLanguage)[0] ?? byQuality(usable)[0] ?? null
}

/** The voice picker's order: best first, novelty voices last. */
export function speechVoicesForPicker<T extends SpeechVoiceInfo>(voices: readonly T[]): T[] {
  return byQuality(voices)
}

/** Whether any Premium or Enhanced voice is installed for `language`. */
export function hasNaturalSpeechVoice(
  voices: readonly SpeechVoiceInfo[],
  language: string
): boolean {
  const code = language.toLowerCase().split(/[-_]/)[0]
  return voices.some(
    (voice) =>
      languageOf(voice) === code &&
      (speechVoiceQuality(voice) === 'premium' || speechVoiceQuality(voice) === 'enhanced')
  )
}

/** The language replies are spoken in: the dictation language, or the app's when dictation detects it. */
export function replySpeechLanguage(
  voiceSettings: Partial<Pick<VoiceSettings, 'dictationLanguage'>> | undefined,
  appLanguage: string
): string {
  const dictation = voiceSettings?.dictationLanguage
  return dictation && dictation !== 'auto' ? dictation : appLanguage
}

/**
 * The one place the voice call, a reply's Read aloud and the settings preview choose how to speak:
 * the saved voice when it is installed, else Automatic; the saved speed, else 1×.
 */
export function resolveReplySpeech<T extends SpeechVoiceInfo>(
  voices: readonly T[],
  voiceSettings:
    | Partial<Pick<VoiceSettings, 'callReplyVoice' | 'callReplyRate' | 'dictationLanguage'>>
    | undefined,
  appLanguage: string
): { voice: T | null; rate: number } {
  const saved = voiceSettings?.callReplyVoice
    ? voices.find((voice) => voice.voiceURI === voiceSettings.callReplyVoice)
    : undefined
  return {
    voice: saved ?? automaticSpeechVoice(voices, replySpeechLanguage(voiceSettings, appLanguage)),
    rate: voiceSettings?.callReplyRate ?? DEFAULT_REPLY_SPEECH_RATE
  }
}

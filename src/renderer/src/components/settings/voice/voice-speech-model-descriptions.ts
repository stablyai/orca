import type { SpeechModelManifest } from '../../../../../shared/speech/speech-types'
import { languageDisplayName } from '@/i18n/ui-intl-formatters'
import type { Translate } from '@/i18n/use-translate'

/** One line on what a model is good at; claims follow the catalog's languages and Orca's speech bench. */
export function speechModelDescription(
  manifest: SpeechModelManifest,
  t: Translate,
  intlLocale: string
): string | undefined {
  if (manifest.provider === 'openai') {
    return t('components.settings.voice.models.sendsToOpenAi', 'Sends your audio to OpenAI.')
  }
  if (manifest.provider === 'openai-compatible') {
    return t(
      'components.settings.voice.models.sendsToCompatible',
      'Sends your audio to the service you set up.'
    )
  }
  if (manifest.type === 'tinyasr') {
    return t(
      'components.settings.voice.models.about.tinyAsr',
      'For {{languages}}. Small download, no GPU needed.',
      {
        languages: new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(
          manifest.languages.map((code) => languageDisplayName(code, intlLocale))
        )
      }
    )
  }
  const languages = manifest.languages.length
  switch (manifest.id) {
    case 'parakeet-tdt-0.6b-v3-int8':
      return t(
        'components.settings.voice.models.about.parakeetV3',
        'Fast. {{languages}} European languages.',
        { languages }
      )
    case 'parakeet-tdt-0.6b-v2-int8':
      return t(
        'components.settings.voice.models.about.parakeetV2',
        'Fast. English only, and the most accurate at it.'
      )
    case 'parakeet-unified-en-0.6b':
      return t(
        'components.settings.voice.models.about.parakeetUnifiedEn',
        'English only. Words appear as you speak.'
      )
    case 'qwen3-asr-0.6b':
      return t(
        'components.settings.voice.models.about.qwen3Asr',
        'Automatically detects {{languages}} languages, including Cantonese and Hindi.',
        { languages }
      )
    case 'whisper-tiny':
      return t(
        'components.settings.voice.models.about.whisperTinyTrial',
        'Small download. Good for trying dictation out.'
      )
    case 'whisper-large-v3-turbo':
      return t(
        'components.settings.voice.models.about.whisperTurbo',
        'Most languages, about 100. Slow without a GPU.'
      )
    case 'sense-voice-zh-en-ja-ko-yue':
      return t(
        'components.settings.voice.models.about.senseVoice',
        'Fast. For Chinese, Japanese and Korean.'
      )
    case 'nemotron-3.5-asr-streaming-0.6b':
      return t(
        'components.settings.voice.models.about.nemotron',
        '{{languages}} languages, including Arabic, Hindi and Japanese.',
        { languages }
      )
    default:
      return undefined
  }
}

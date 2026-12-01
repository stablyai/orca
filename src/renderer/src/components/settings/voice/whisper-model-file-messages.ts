import type { WhisperModelFileFailure } from '../../../../../shared/speech/models/whisper-model-file'
import type { Translate } from '@/i18n/use-translate'
import { languageDisplayName } from '@/i18n/ui-intl-formatters'

/** Why a picked Whisper file was not kept, for the toast title. */
export function whisperModelFileFailureMessage(
  failure: WhisperModelFileFailure,
  t: Translate,
  intlLocale?: string
): string {
  switch (failure.reason) {
    case 'unreadable':
      return t(
        'components.settings.voice.models.fileUnreadable',
        'That file is not a Whisper model. Choose a ggml .bin or .gguf Whisper file.'
      )
    case 'not-whisper':
      return t(
        'components.settings.voice.models.fileNotWhisper',
        'That file is a speech model, but not a Whisper one.'
      )
    case 'load-failed':
      return t(
        'components.settings.voice.models.fileLoadFailed',
        'The speech engine could not load that file: {{error}}',
        { error: failure.error }
      )
    case 'language':
      return t(
        'components.settings.voice.models.fileLanguage',
        'That model does not transcribe {{language}}. Choose another file or change the dictation language.',
        { language: languageDisplayName(failure.language, intlLocale) }
      )
  }
}

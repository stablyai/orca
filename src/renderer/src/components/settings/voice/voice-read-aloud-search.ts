import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const VOICE_READ_ALOUD_ANCHOR = 'voice-read-aloud'

// Kept beside the pane's catalog, which is at its line limit.
export function getReadAloudSearchEntry(): SettingsSearchEntry {
  return {
    targetSectionId: VOICE_READ_ALOUD_ANCHOR,
    title: translate('auto.components.settings.voice.pane.search.readAloudTitle', 'Read aloud'),
    description: translate(
      'auto.components.settings.voice.pane.search.readAloudDescription',
      'The voice server Orca Mobile reads replies aloud with.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.voice.pane.search.7640ed9848', 'voice'),
      ...translateSearchKeyword('auto.components.settings.voice.pane.search.ttsKeyword', 'tts'),
      ...translateSearchKeyword(
        'auto.components.settings.voice.pane.search.textToSpeechKeyword',
        'text to speech'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.voice.pane.search.kokoroKeyword',
        'kokoro'
      )
    ]
  }
}

import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const VOICE_READ_ALOUD_ANCHOR = 'voice-read-aloud'

export const getVoiceReadAloudSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  targetSectionId: VOICE_READ_ALOUD_ANCHOR,
  title: translate('components.settings.voice.readAloud.title', 'Read aloud'),
  description: translate(
    'components.settings.voice.readAloud.searchDescription',
    'Pick the voice and speed used to read agent replies aloud.'
  ),
  keywords: [
    ...translateSearchKeyword('auto.components.settings.voice.pane.search.7640ed9848', 'voice'),
    ...translateSearchKeyword('components.settings.voice.readAloud.searchKeywordSpeak', 'speak'),
    ...translateSearchKeyword(
      'components.settings.voice.readAloud.searchKeywordTts',
      'text to speech'
    ),
    ...translateSearchKeyword('components.settings.voice.readAloud.searchKeywordSpeed', 'speed')
  ]
}))

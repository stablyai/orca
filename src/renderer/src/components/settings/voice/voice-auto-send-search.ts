import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getVoiceAutoSendSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('components.settings.voice.autoSend.label', 'Send when dictation ends'),
  description: translate(
    'auto.components.settings.voice.pane.search.autoSendDescription',
    'Send a dictated chat message after a short pause you can cancel.'
  ),
  keywords: [
    ...translateSearchKeyword('auto.components.settings.voice.pane.search.7640ed9848', 'voice'),
    ...translateSearchKeyword('auto.components.settings.voice.pane.search.089d31a45b', 'dictation'),
    ...translateSearchKeyword(
      'auto.components.settings.voice.pane.search.autoSendKeyword',
      'auto send'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.voice.pane.search.handsFreeKeyword',
      'hands-free'
    )
  ]
}))

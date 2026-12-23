import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

export const VOICE_OUTSIDE_ORCA_ANCHOR = 'voice-dictation-outside-orca'

// Only the Linux desktop app can hand the shortcut to the desktop.
export const getVoiceOutsideOrcaSearchEntries = createLocalizedCatalog((): SettingsSearchEntry[] =>
  getRendererAppPlatform() === 'linux' && !isWebClientLocation()
    ? [
        {
          targetSectionId: VOICE_OUTSIDE_ORCA_ANCHOR,
          title: translate(
            'auto.components.settings.voice.pane.search.outsideOrcaTitle',
            'Use dictation shortcut outside Orca'
          ),
          description: translate(
            'auto.components.settings.voice.pane.search.outsideOrcaDescription',
            'Start dictation while another app is in front.'
          ),
          keywords: [
            ...translateSearchKeyword(
              'auto.components.settings.voice.pane.search.089d31a45b',
              'dictation'
            ),
            ...translateSearchKeyword(
              'auto.components.settings.voice.pane.search.outsideOrcaKeyword',
              'global shortcut'
            )
          ]
        }
      ]
    : []
)

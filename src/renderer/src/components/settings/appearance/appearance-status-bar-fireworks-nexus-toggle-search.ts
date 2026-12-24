import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getFireworksNexusStatusBarToggleSearchEntry(): {
  id: StatusBarItem
  title: string
  description: string
  keywords: string[]
  toggleDescription: string
} {
  return {
    id: 'fireworks-nexus',
    title: translate(
      'auto.components.settings.appearance.search.fireworksNexusTitle',
      'Fireworks Nexus usage'
    ),
    description: translate(
      'auto.components.settings.appearance.search.fireworksNexusDescription',
      'Show your Fireworks Nexus plan usage in the status bar.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.896eb53fd4',
        'status bar'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.fireworks',
        'fireworks'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.fireworksNexus',
        'nexus'
      ),
      ...translateSearchKeyword('auto.components.settings.appearance.search.00a028f25f', 'usage'),
      // Keeps the English title phrase findable after the title is translated.
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.fireworksNexusTitle',
        'Fireworks Nexus usage'
      )
    ],
    toggleDescription: translate(
      'settings.appearance.statusBar.fireworksNexusToggleDescription',
      'Nexus plan usage.'
    )
  }
}

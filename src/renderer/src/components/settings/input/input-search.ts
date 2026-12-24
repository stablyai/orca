import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getInputPaneSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.input.search.0e98af0293',
      'Middle-click paste from selection'
    ),
    description: translate(
      'auto.components.settings.input.search.874d88f4a6',
      'Uses the Linux selection clipboard or a private buffer elsewhere. On by default on Linux and macOS.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.input.search.b51d47ceb7', 'input'),
      ...translateSearchKeyword('auto.components.settings.input.search.e25165320e', 'editing'),
      ...translateSearchKeyword('auto.components.settings.input.search.e5cd0e7a46', 'selection'),
      ...translateSearchKeyword(
        'auto.components.settings.input.search.de51e18ee9',
        'primary selection'
      ),
      ...translateSearchKeyword('auto.components.settings.input.search.31ba58c8ae', 'middle click'),
      ...translateSearchKeyword('auto.components.settings.input.search.5fb84ba77f', 'middle mouse'),
      ...translateSearchKeyword('auto.components.settings.input.search.c4440c3986', 'paste'),
      ...translateSearchKeyword('auto.components.settings.input.search.7059cfb00a', 'clipboard'),
      ...translateSearchKeyword('auto.components.settings.input.search.71905435dd', 'x11'),
      ...translateSearchKeyword('auto.components.settings.input.search.26c83b06c5', 'linux'),
      ...translateSearchKeyword('auto.components.settings.input.search.886597d6b3', 'macos')
    ]
  }
])

export const getSwipeNavigationSearchEntry = createLocalizedCatalog(() => ({
  title: translate('settings.input.swipeNavigation.title', 'Swipe back and forward'),
  description: translate(
    'settings.input.swipeNavigation.description',
    'Swipe sideways on the trackpad to move through workspace and browser history. macOS trackpad settings still apply.'
  ),
  keywords: [
    ...translateSearchKeyword('settings.input.swipeNavigation.keywords.swipe', 'swipe'),
    ...translateSearchKeyword('settings.input.swipeNavigation.keywords.trackpad', 'trackpad'),
    ...translateSearchKeyword('settings.input.swipeNavigation.keywords.gesture', 'gesture'),
    ...translateSearchKeyword('settings.input.swipeNavigation.keywords.history', 'history')
  ]
}))

import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

// The steps render only after Agent browser use is on, so both results land on its block.
export const BROWSER_USE_SETTINGS_TARGET_ID = 'browser-use'

export const getBrowserUsePaneSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: BROWSER_USE_SETTINGS_TARGET_ID,
    title: translate(
      'auto.components.settings.browser.use.search.e72d500ca5',
      'Install browser use skill'
    ),
    description: translate(
      'auto.components.settings.browser.use.search.a7e82445fa',
      "Install the Browser Use skill so agents can operate Orca's browser."
    ),
    keywords: searchKeywords([
      ['auto.components.settings.browser.use.search.ba4eb53b72', 'browser use'],
      ['auto.components.settings.browser.use.search.a2d489263e', 'skill'],
      ['auto.components.settings.browser.use.search.9d97446873', 'agent'],
      ['auto.components.settings.browser.use.search.e5a784bc54', 'install'],
      ['auto.components.settings.browser.use.search.f5b8fdddf5', 'orca-cli'],
      ['auto.components.settings.browser.use.search.a57c2172dc', 'agent-browser'],
      ['auto.components.settings.browser.use.search.cee44fb442', 'automation']
    ])
  },
  {
    targetSectionId: BROWSER_USE_SETTINGS_TARGET_ID,
    title: translate(
      'auto.components.settings.browser.use.search.9e2bfa1405',
      'Import browser cookies'
    ),
    description: translate(
      'auto.components.settings.browser.use.search.2fb24d17db',
      'Import cookies from Chrome, Edge, or other browsers so agents can reuse your logins.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.browser.use.search.ba4eb53b72', 'browser use'],
      ['auto.components.settings.browser.use.search.fb8178824f', 'cookies'],
      ['auto.components.settings.browser.use.search.02837ee497', 'session'],
      ['auto.components.settings.browser.use.search.d5ad1f7aad', 'import'],
      ['auto.components.settings.browser.use.search.48557f639c', 'login'],
      ['auto.components.settings.browser.use.search.96ce3d2de2', 'auth'],
      ['auto.components.settings.browser.use.search.088e7a9012', 'chrome'],
      ['auto.components.settings.browser.use.search.2e1b09897b', 'edge'],
      ['auto.components.settings.browser.use.search.ab349a2dd0', 'arc'],
      ['auto.components.settings.browser.use.search.20c1323d1e', 'computer use'],
      ['auto.components.settings.browser.use.search.63a66da648', 'system browser'],
      ['auto.components.settings.browser.use.search.62e2a790c0', 'existing session'],
      ['auto.components.settings.browser.use.search.59968bb9b4', 'authenticated browser'],
      ['auto.components.settings.browser.use.search.22fb801af8', 'chrome profile'],
      ['auto.components.settings.browser.use.search.d5afa54d21', 'edge profile'],
      ['auto.components.settings.browser.use.search.3f4c559deb', 'arc profile']
    ])
  }
])

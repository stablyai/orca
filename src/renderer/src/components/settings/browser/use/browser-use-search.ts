import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../../search/settings-search-keywords'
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
      "Install the Browser Use skill so agents can operate Kairo's browser."
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.ba4eb53b72',
        'browser use'
      ),
      ...translateSearchKeyword('auto.components.settings.browser.use.search.a2d489263e', 'skill'),
      ...translateSearchKeyword('auto.components.settings.browser.use.search.9d97446873', 'agent'),
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.e5a784bc54',
        'install'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.f5b8fdddf5',
        'kairo-cli'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.a57c2172dc',
        'agent-browser'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.cee44fb442',
        'automation'
      )
    ]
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
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.ba4eb53b72',
        'browser use'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.fb8178824f',
        'cookies'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.02837ee497',
        'session'
      ),
      ...translateSearchKeyword('auto.components.settings.browser.use.search.d5ad1f7aad', 'import'),
      ...translateSearchKeyword('auto.components.settings.browser.use.search.48557f639c', 'login'),
      ...translateSearchKeyword('auto.components.settings.browser.use.search.96ce3d2de2', 'auth'),
      ...translateSearchKeyword('auto.components.settings.browser.use.search.088e7a9012', 'chrome'),
      ...translateSearchKeyword('auto.components.settings.browser.use.search.2e1b09897b', 'edge'),
      ...translateSearchKeyword('auto.components.settings.browser.use.search.ab349a2dd0', 'arc'),
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.20c1323d1e',
        'computer use'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.63a66da648',
        'system browser'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.62e2a790c0',
        'existing session'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.59968bb9b4',
        'authenticated browser'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.22fb801af8',
        'chrome profile'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.d5afa54d21',
        'edge profile'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.use.search.3f4c559deb',
        'arc profile'
      )
    ]
  }
])

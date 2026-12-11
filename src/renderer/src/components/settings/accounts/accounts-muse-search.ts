import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const ACCOUNTS_MUSE_SECTION_ID = 'accounts-muse'

export const getAccountsMuseSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_MUSE_SECTION_ID,
    title: translate(
      'auto.components.settings.accounts.search.muse.title',
      'Muse usage & quota probe'
    ),
    description: translate(
      'auto.components.settings.accounts.search.muse.description',
      'Reads Muse subscription quota via read-only muse usage --json, with an opt-in low-cost refresh probe after inactivity.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.muse.kw.muse', 'muse'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.muse.kw.probe', 'probe'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.muse.kw.quota', 'quota'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.muse.kw.cooldown',
        'cooldown'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.muse.kw.inactivity',
        'inactivity threshold'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.muse.kw.interval',
        'minimum probe interval'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.muse.kw.retries',
        'maximum retries'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.usage',
        'usage'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.rateLimit',
        'rate limit'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.statusBar',
        'status bar'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.muse.title',
        'Muse usage & quota probe'
      )
    ]
  }
])

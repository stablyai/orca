import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

/** Stable Settings deep-link / scroll target for the Show both quotas switch. */
export const STATUS_BAR_SHOW_BOTH_QUOTAS_SETTING_ID = 'status-bar-show-both-quotas'

export const getStatusBarShowBothQuotasEntry = createLocalizedCatalog(() => ({
  title: translate(
    'auto.components.settings.appearance.search.statusBarShowBothQuotasTitle',
    'Show both quotas'
  ),
  description: translate(
    'auto.components.settings.appearance.search.statusBarShowBothQuotasDescription',
    'In Compact view, show the session and weekly percentages instead of only the tightest quota.'
  ),
  keywords: [
    ...translateSearchKeyword(
      'auto.components.settings.appearance.search.896eb53fd4',
      'status bar'
    ),
    ...translateSearchKeyword('auto.components.settings.appearance.search.00a028f25f', 'usage'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.c759741d77', 'quota'),
    ...translateSearchKeyword('auto.components.settings.appearance.search.weekly', 'weekly'),
    ...translateSearchKeyword('auto.components.settings.appearance.search.5h', '5h')
  ]
}))

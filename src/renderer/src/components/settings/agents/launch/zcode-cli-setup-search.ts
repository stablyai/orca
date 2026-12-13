import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { translateSearchKeyword } from '../../search/settings-search-keywords'

export const getZcodeCliSetupSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.ZcodeCliSetupSection.title', 'Use GLM with ZCode'),
  description: translate(
    'auto.components.settings.ZcodeCliSetupSection.description',
    'Sign in to use GLM as a coding agent. The quota API key above only monitors usage; ZCode owns its own sign-in and model selection.'
  ),
  keywords: [
    ...translateSearchKeyword('auto.components.settings.appearance.search.zcode', 'zcode'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.zcodePlan.kw.glm', 'glm'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.b0a4e8c6d9', 'oauth'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.a9f3d7b5c8', 'login'),
    ...translateSearchKeyword('auto.components.settings.repository.search.fa3131f223', 'model'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.3a9b6d2c4e', 'api key')
  ]
}))

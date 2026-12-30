import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../../search/settings-search-keywords'

export const getOrcaAccountSettingsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.orcaAccount.account', 'Orca account'),
    description: translate(
      'auto.components.settings.orcaAccount.searchDescription',
      'Sign in or out of the account used by Artifacts and Orca Relay.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.orcaAccount.keywordAccount', 'account'],
      ['auto.components.settings.orcaAccount.avatar', 'Profile picture', { aliases: ['avatar'] }],
      ['auto.components.settings.orcaAccount.keywordLogin', 'login'],
      ['auto.components.settings.orcaAccount.keywordLogout', 'logout'],
      ['auto.components.settings.orcaAccount.keywordSignIn', 'sign in'],
      ['auto.components.settings.orcaAccount.keywordSignOut', 'sign out'],
      ['auto.components.settings.orcaAccount.keywordRelay', 'relay'],
      ['auto.components.settings.orcaAccount.keywordCloud', 'cloud']
    ])
  }
])

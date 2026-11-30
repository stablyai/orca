import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getProfilesSettingsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('orcaProfiles.manage.searchTitle', 'Manage profiles'),
    description: translate(
      'orcaProfiles.manage.searchDescription',
      'Create, rename, switch and delete profiles.'
    ),
    keywords: [
      ...translateSearchKeyword('orcaProfiles.manage.keywordProfile', 'profile'),
      ...translateSearchKeyword('orcaProfiles.manage.keywordRename', 'rename'),
      ...translateSearchKeyword('orcaProfiles.manage.keywordDelete', 'delete'),
      ...translateSearchKeyword('orcaProfiles.manage.keywordSwitch', 'switch'),
      ...translateSearchKeyword('orcaProfiles.manage.keywordWork', 'work'),
      ...translateSearchKeyword('orcaProfiles.manage.keywordPersonal', 'personal')
    ]
  }
])

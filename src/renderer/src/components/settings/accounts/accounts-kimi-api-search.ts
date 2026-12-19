import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getLocalKimiApi } from '../../status-bar/usage/use-kimi-balance'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export function isKimiApiVisible(target: RuntimeClientTarget, desktopHost: boolean): boolean {
  return target.kind === 'local' && desktopHost && !!getLocalKimiApi()
}

export const getKimiSearch = createLocalizedCatalog(() => [
  {
    targetSectionId: 'accounts-kimi-api',
    title: translate('kimiApi.title', 'Kimi API'),
    description: translate('kimiApi.description', 'Moonshot · CNY'),
    keywords: [
      ...translateSearchKeyword('kimiApi.searchCash', 'cash'),
      ...translateSearchKeyword('kimiApi.searchBalance', 'balance'),
      ...translateSearchKeyword('kimiApi.searchVouchers', 'vouchers'),
      ...translateSearchKeyword('kimiApi.title', 'Kimi API'),
      ...translateSearchKeyword('kimiApi.description', 'Moonshot · CNY')
    ]
  }
])

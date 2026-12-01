import type { SettingsSearchEntry } from '../../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../../search/settings-search-keywords'

export const getAdvancedNetworkProxySearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.AdvancedNetworkSettingsSection.c46cdbbd4e',
      'Network'
    ),
    description: translate(
      'auto.components.settings.AdvancedNetworkSettingsSection.823e0f15b1',
      'Proxy URL for Orca network requests and local terminal children.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.general.search.20b711ac9e', 'proxy'),
      ...translateSearchKeyword('auto.components.settings.general.search.8f03d44672', 'http_proxy'),
      ...translateSearchKeyword(
        'auto.components.settings.general.search.b9096a44cf',
        'https_proxy'
      ),
      ...translateSearchKeyword('auto.components.settings.general.search.91a46caafc', 'no_proxy'),
      ...translateSearchKeyword('auto.components.settings.general.search.3a73054565', 'bypass'),
      ...translateSearchKeyword('auto.components.settings.general.search.3566fce83f', 'localhost'),
      ...translateSearchKeyword('auto.components.settings.general.search.c56cb6f1c2', 'network'),
      ...translateSearchKeyword('auto.components.settings.general.search.nodeDistMirror', 'mirror'),
      ...translateSearchKeyword('auto.components.settings.general.search.nodeDistNodejs', 'nodejs')
    ]
  })
)

export const getAdvancedNetworkTrustSystemCaSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate('settings.network.trustSystemCa.title', 'Trust system root certificates'),
    description: translate(
      'settings.network.trustSystemCa.description',
      'Trust root certificates from your operating system for Orca Cloud, Relay, Webhooks, and integrations behind corporate VPNs or TLS-inspecting proxies. Applies immediately to Orca requests and newly started plugin workers.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'settings.network.trustSystemCa.keywords.certificate',
        'certificate'
      ),
      ...translateSearchKeyword(
        'settings.network.trustSystemCa.keywords.certificates',
        'certificates'
      ),
      ...translateSearchKeyword('settings.network.trustSystemCa.keywords.ca', 'ca'),
      ...translateSearchKeyword('settings.network.trustSystemCa.keywords.tls', 'tls'),
      ...translateSearchKeyword('settings.network.trustSystemCa.keywords.ssl', 'ssl'),
      ...translateSearchKeyword('settings.network.trustSystemCa.keywords.vpn', 'vpn'),
      ...translateSearchKeyword('settings.network.trustSystemCa.keywords.proxy', 'proxy'),
      ...translateSearchKeyword('settings.network.trustSystemCa.keywords.corporate', 'corporate'),
      ...translateSearchKeyword('settings.network.trustSystemCa.keywords.root', 'root'),
      ...translateSearchKeyword('settings.network.trustSystemCa.keywords.system', 'system'),
      ...translateSearchKeyword('settings.network.trustSystemCa.keywords.warp', 'warp'),
      ...translateSearchKeyword('settings.network.trustSystemCa.keywords.zscaler', 'zscaler')
    ]
  })
)

export const getAdvancedNetworkSearchEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  getAdvancedNetworkProxySearchEntry(),
  getAdvancedNetworkTrustSystemCaSearchEntry()
])

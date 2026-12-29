import type { SettingsSearchEntry } from '../search/settings-search'
import { getAdvancedNetworkSearchEntries } from './network/advanced-network-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { isMacUserAgent, isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

/** The choice is applied by the local desktop at startup, and only Windows/macOS honour it. */
export function isGpuPreferenceSettingAvailable(): boolean {
  return !isWebClientLocation() && (isWindowsUserAgent() || isMacUserAgent())
}

export const getAdvancedSearchEntry = createLocalizedCatalog(
  () =>
    ({
      http1Compatibility: {
        title: translate(
          'auto.components.settings.advanced.search.11eea3da72',
          'HTTP/1.1 Compatibility'
        ),
        description: translate(
          'auto.components.settings.advanced.search.585f56fae0',
          'Use HTTP/1.1 for Electron networking when HTTP/2 fails behind a proxy.'
        ),
        keywords: searchKeywords([
          ['auto.components.settings.advanced.search.e04e9db503', 'advanced'],
          ['auto.components.settings.advanced.search.2b4d26d11e', 'networking'],
          ['auto.components.settings.advanced.search.4d44352eea', 'network'],
          ['auto.components.settings.advanced.search.48a1c8f534', 'http'],
          ['auto.components.settings.advanced.search.4b4ae4345a', 'http2'],
          ['auto.components.settings.advanced.search.a0f71bd909', 'http/2'],
          ['auto.components.settings.advanced.search.f8ff125ebe', 'http1'],
          ['auto.components.settings.advanced.search.621233008b', 'http/1.1'],
          ['auto.components.settings.advanced.search.65bf6af262', 'compatibility'],
          ['auto.components.settings.advanced.search.f98a60af11', 'proxy'],
          ['auto.components.settings.advanced.search.4383251647', 'vpn'],
          ['auto.components.settings.advanced.search.79e0947e95', 'support'],
          ['auto.components.settings.advanced.search.6576fce4d2', 'troubleshooting'],
          ['auto.components.settings.advanced.search.e61ed8ab33', 'updates'],
          ['auto.components.settings.advanced.search.a7002e1ac4', 'updater']
        ])
      },
      gpuPreference: {
        title: translate('settings.gpuPreference.title', 'Graphics processor (GPU)'),
        description: translate(
          'settings.gpuPreference.description',
          'Choose which GPU Orca runs on when this computer has more than one.'
        ),
        keywords: searchKeywords([
          [
            'settings.gpuPreference.keywords.gpu',
            'gpu',
            { aliases: ['nvidia', 'amd', 'intel', 'radeon', 'geforce'] }
          ],
          ['settings.gpuPreference.keywords.graphics', 'graphics'],
          ['settings.gpuPreference.keywords.videoCard', 'video card'],
          ['settings.gpuPreference.keywords.integrated', 'integrated'],
          ['settings.gpuPreference.keywords.discrete', 'discrete'],
          ['settings.gpuPreference.keywords.battery', 'battery'],
          ['settings.gpuPreference.keywords.performance', 'performance']
        ])
      },
      uninstall: {
        title: translate('settings.uninstall.title', 'Uninstall Orca'),
        description: translate(
          'settings.uninstall.searchDescription',
          'Remove agent hooks, the orca command, the orca serve server and hooks on SSH hosts.'
        ),
        keywords: searchKeywords([
          ['settings.uninstall.keywords.uninstall', 'uninstall'],
          ['settings.uninstall.keywords.remove', 'remove'],
          ['settings.uninstall.keywords.delete', 'delete'],
          ['settings.uninstall.keywords.cleanup', 'cleanup'],
          ['settings.uninstall.keywords.hooks', 'hooks']
        ])
      },
      deleteAccount: {
        title: translate('settings.deleteAccount.title', 'Delete Orca account'),
        description: translate(
          'settings.deleteAccount.description',
          'Permanently deletes your Orca account and its cloud data.'
        ),
        keywords: searchKeywords([
          ['settings.deleteAccount.keywords.deleteAccount', 'delete account'],
          ['settings.deleteAccount.keywords.removeAccount', 'remove account'],
          ['settings.deleteAccount.keywords.erase', 'erase'],
          ['settings.deleteAccount.keywords.closeAccount', 'close account'],
          ['settings.deleteAccount.keywords.gdpr', 'GDPR']
        ])
      }
    }) satisfies Record<string, SettingsSearchEntry>
)

export function getAdvancedPaneSearchEntries(
  options: { includeDeleteAccount?: boolean } = {}
): SettingsSearchEntry[] {
  return [
    ...getAdvancedNetworkSearchEntries(),
    getAdvancedSearchEntry().http1Compatibility,
    ...(isGpuPreferenceSettingAvailable() ? [getAdvancedSearchEntry().gpuPreference] : []),
    getAdvancedSearchEntry().uninstall,
    ...(options.includeDeleteAccount ? [getAdvancedSearchEntry().deleteAccount] : [])
  ]
}

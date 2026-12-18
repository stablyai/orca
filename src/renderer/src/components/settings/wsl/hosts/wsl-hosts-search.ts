import type { SettingsSearchEntry } from '../../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getWslHostsSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.wslHostsExperimental.title', 'WSL distros as hosts'),
  description: translate(
    'auto.components.settings.wslHosts.settingDescription',
    'Run Git and terminals and access files inside WSL 2. Turning this off blocks new hosts and project moves. Existing hosts keep running.'
  ),
  keywords: [
    ...translateSearchKeyword('auto.components.settings.wslHostsExperimental.keywordWsl', 'wsl'),
    ...translateSearchKeyword(
      'auto.components.settings.wslHostsExperimental.keywordLinux',
      'linux'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.wslHostsExperimental.keywordDistro',
      'distro'
    )
  ],
  targetSectionId: 'wsl-hosts'
}))

/** Indexed only on Windows desktops whose preload exposes WSL hosts. */
export function getWslHostsSearchEntries(): SettingsSearchEntry[] {
  return typeof window !== 'undefined' && window.api?.runtimeEnvironments?.wslHosts
    ? [getWslHostsSearchEntry()]
    : []
}

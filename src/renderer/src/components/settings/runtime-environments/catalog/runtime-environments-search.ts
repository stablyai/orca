import type { SettingsSearchEntry } from '../../search/settings-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getMachineNameSearchKeywords } from '../../machine-identity/machine-name-search'

export const getRuntimeEnvironmentsSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.runtime.environments.search.24cc0a2244',
      'Remote Orca servers'
    ),
    description: translate(
      'auto.components.settings.runtime.environments.search.addShareDefault',
      'Add a remote Orca server, share this computer, or choose where new projects open.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.runtime.environments.search.d198440ce3', 'runtime'],
      ['auto.components.settings.runtime.environments.search.ebd5369acf', 'environment'],
      ['auto.components.settings.runtime.environments.search.09568ccc65', 'server'],
      ['auto.components.settings.runtime.environments.search.d760866285', 'client'],
      ['auto.components.settings.runtime.environments.search.5cd7dca3b8', 'remote'],
      ['auto.components.settings.runtime.environments.search.104f4d7dbd', 'pairing'],
      ['auto.components.settings.runtime.environments.search.81444c4102', 'pairing url'],
      ['auto.components.settings.runtime.environments.search.f1575f1e09', 'web client'],
      ['auto.components.settings.runtime.environments.search.45501ff2c3', 'cloud'],
      ['auto.components.settings.runtime.environments.search.772e3b4753', 'vm'],
      ['auto.components.settings.runtime.environments.search.c6e5a03aa0', 'dev box'],
      ['auto.components.settings.runtime.environments.search.defaultHostKeyword', 'default host'],
      ['auto.components.settings.runtime.environments.search.newProjectsKeyword', 'new projects'],
      // Retain the former setting name for existing users’ searches.
      ['auto.components.settings.runtime.environments.search.activeServerKeyword', 'active server'],
      ['auto.components.settings.managedServers.search.title', 'Orca on your SSH hosts'],
      ['auto.components.settings.managedServers.search.keywordSsh', 'ssh'],
      [
        'auto.components.settings.runtime.environments.search.shareComputerKeyword',
        'share this computer'
      ],
      ['auto.components.settings.runtime.environments.search.accessLinkKeyword', 'access link'],
      ['auto.components.settings.runtime.environments.search.installKeyword', 'install server'],
      // Retain the former section name for existing users’ searches.
      ['auto.components.settings.managedServers.search.keywordFormerName', 'managed servers'],
      ['settings.listenPort.label', 'Listening port'],
      // Index machine-name fields mounted by Share this computer.
      ...getMachineNameSearchKeywords()
    ])
  })
)

export const getWebRuntimeEnvironmentsSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.runtime.environments.search.24cc0a2244',
      'Remote Orca servers'
    ),
    description: translate(
      'auto.components.settings.runtime.environments.search.baec27aa8f',
      'Connect this browser to a saved Orca server.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.runtime.environments.search.d198440ce3', 'runtime'],
      ['auto.components.settings.runtime.environments.search.ebd5369acf', 'environment'],
      ['auto.components.settings.runtime.environments.search.09568ccc65', 'server'],
      ['auto.components.settings.runtime.environments.search.d760866285', 'client'],
      ['auto.components.settings.runtime.environments.search.5cd7dca3b8', 'remote'],
      ['auto.components.settings.runtime.environments.search.2bd988d041', 'pairing code'],
      ['auto.components.settings.runtime.environments.search.45501ff2c3', 'cloud'],
      ['auto.components.settings.runtime.environments.search.772e3b4753', 'vm']
    ])
  })
)

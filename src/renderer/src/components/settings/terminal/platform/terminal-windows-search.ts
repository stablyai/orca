import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getTerminalWindowsAdministratorSearchEntry = createLocalizedCatalog(() => [
  {
    title: translate('settings.terminal.windows.administratorLabel', 'Administrator mode'),
    description: translate(
      'settings.terminal.windows.administratorSearchDescription',
      'See Orca’s Windows permissions or restart with administrator approval.'
    ),
    keywords: searchKeywords([
      ...getWindowsShellEntry()[0].keywords,
      ['settings.terminal.windows.keywordAdmin', 'admin'],
      ['settings.terminal.windows.keywordAdministrator', 'administrator'],
      ['settings.terminal.windows.keywordElevated', 'elevated'],
      ['settings.terminal.windows.keywordPermissions', 'permissions'],
      ['settings.terminal.windows.keywordRestart', 'restart'],
      ['settings.terminal.windows.keywordUac', 'uac', { englishOnly: true }]
    ])
  }
])

const getWindowsShellEntry = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.terminal.windows.search.94792c10ac',
      'Default shell'
    ),
    description: translate(
      'auto.components.settings.terminal.windows.search.713c4a2f92',
      'Choose the default shell for new terminal panes on Windows.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.windows.search.e7d2793b03', 'terminal'],
      ['auto.components.settings.terminal.windows.search.28ff08ed35', 'windows'],
      ['auto.components.settings.terminal.windows.search.7c7056940a', 'shell'],
      ['auto.components.settings.terminal.windows.search.2d99cd91be', 'powershell'],
      ['auto.components.settings.terminal.windows.search.6cd20b9e64', 'cmd'],
      ['auto.components.settings.terminal.windows.search.12519edb5d', 'command prompt'],
      ['auto.components.settings.terminal.windows.search.04994f6929', 'default'],
      ['auto.components.settings.terminal.windows.search.591912177b', 'git bash'],
      ['auto.components.settings.terminal.windows.search.5a2db98d23', 'bash'],
      ['auto.components.settings.terminal.windows.search.07ec155fb6', 'bash.exe']
    ])
  }
])

export const getTerminalWindowsShellSearchEntry = createLocalizedCatalog(() => {
  const [shell] = getWindowsShellEntry()
  const pwsh = searchKeywords([
    [
      'auto.components.settings.terminal.windows.search.d414022016',
      'pwsh',
      { aliases: ['powershell (pwsh)', 'powershell 7+'] }
    ]
  ])
  return [{ ...shell, keywords: [...shell.keywords, ...pwsh] }]
})

export const getTerminalWindowsPowershellImplementationSearchEntry = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.terminal.windows.search.6efd8b2174',
      'PowerShell version'
    ),
    description: translate(
      'auto.components.settings.terminal.windows.search.41a69bc24d',
      'Choose Windows PowerShell or PowerShell 7+ for new PowerShell panes.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.windows.search.e7d2793b03', 'terminal'],
      ['auto.components.settings.terminal.windows.search.28ff08ed35', 'windows'],
      ['auto.components.settings.terminal.windows.search.2d99cd91be', 'powershell'],
      translate(
        'auto.components.settings.terminal.windows.search.f9162f0b8e',
        'windows powershell'
      ),
      ['auto.components.settings.terminal.windows.search.768613e483', 'powershell 7'],
      ['auto.components.settings.terminal.windows.search.d414022016', 'pwsh'],
      ['auto.components.settings.terminal.windows.search.4af2f7526e', 'version'],
      ['auto.components.settings.terminal.windows.search.d57f870938', 'advanced']
    ])
  }
])

export const getTerminalRightClickToPasteSearchEntry = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.terminal.windows.search.f0b8448570',
      'Right-click to paste'
    ),
    description: translate(
      'auto.components.settings.terminal.windows.search.8ba875c132',
      'Right-click pastes. Ctrl+right-click opens the menu.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.windows.search.e7d2793b03', 'terminal'],
      ['auto.components.settings.terminal.windows.search.e55186fe2b', 'right click'],
      ['auto.components.settings.terminal.windows.search.fcfa53920b', 'paste'],
      ['auto.components.settings.terminal.windows.search.4d09141a42', 'context menu']
    ])
  }
])

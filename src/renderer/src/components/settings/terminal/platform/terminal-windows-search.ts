import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getTerminalWindowsAdministratorSearchEntry = createLocalizedCatalog(() => [
  {
    title: translate('settings.terminal.windows.administratorLabel', 'Administrator mode'),
    description: translate(
      'settings.terminal.windows.administratorSearchDescription',
      'See Orca’s Windows permissions or restart with administrator approval.'
    ),
    keywords: [
      ...getTerminalWindowsShellSearchEntry()[0].keywords,
      ...translateSearchKeyword('settings.terminal.windows.keywordAdmin', 'admin'),
      ...translateSearchKeyword('settings.terminal.windows.keywordAdministrator', 'administrator'),
      ...translateSearchKeyword('settings.terminal.windows.keywordElevated', 'elevated'),
      ...translateSearchKeyword('settings.terminal.windows.keywordPermissions', 'permissions'),
      ...translateSearchKeyword('settings.terminal.windows.keywordRestart', 'restart'),
      ...translateSearchKeyword('settings.terminal.windows.keywordUac', 'uac', {
        englishOnly: true
      })
    ]
  }
])

export const getTerminalWindowsShellEntriesByKey = createLocalizedCatalog(() => ({
  defaultShell: {
    title: translate(
      'auto.components.settings.terminal.windows.search.94792c10ac',
      'Default shell'
    ),
    description: translate(
      'auto.components.settings.terminal.windows.search.713c4a2f92',
      'Choose the default shell for new terminal panes on Windows.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.terminal.windows.search.e7d2793b03',
        'terminal'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.windows.search.28ff08ed35',
        'windows'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.windows.search.7c7056940a',
        'shell'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.windows.search.2d99cd91be',
        'powershell'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.windows.search.6cd20b9e64',
        'cmd'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.windows.search.12519edb5d',
        'command prompt'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.windows.search.04994f6929',
        'default'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.windows.search.591912177b',
        'git bash'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.windows.search.5a2db98d23',
        'bash'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.windows.search.07ec155fb6',
        'bash.exe'
      )
    ]
  }
}))

export const getTerminalWindowsShellSearchEntry = createLocalizedCatalog(() =>
  Object.values(getTerminalWindowsShellEntriesByKey())
)

export const getTerminalWindowsPowershellImplementationEntriesByKey = createLocalizedCatalog(
  () => ({
    powershellVersion: {
      title: translate(
        'auto.components.settings.terminal.windows.search.6efd8b2174',
        'PowerShell version'
      ),
      description: translate(
        'auto.components.settings.terminal.windows.search.41a69bc24d',
        'Choose whether the PowerShell shell option launches Windows PowerShell or PowerShell 7+ for new terminal panes.'
      ),
      keywords: [
        ...translateSearchKeyword(
          'auto.components.settings.terminal.windows.search.e7d2793b03',
          'terminal'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.terminal.windows.search.28ff08ed35',
          'windows'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.terminal.windows.search.2d99cd91be',
          'powershell'
        ),
        translate(
          'auto.components.settings.terminal.windows.search.f9162f0b8e',
          'windows powershell'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.terminal.windows.search.768613e483',
          'powershell 7'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.terminal.windows.search.d414022016',
          'pwsh'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.terminal.windows.search.4af2f7526e',
          'version'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.terminal.windows.search.d57f870938',
          'advanced'
        )
      ]
    }
  })
)

export const getTerminalWindowsPowershellImplementationSearchEntry = createLocalizedCatalog(() =>
  Object.values(getTerminalWindowsPowershellImplementationEntriesByKey())
)

export const getTerminalRightClickToPasteEntriesByKey = createLocalizedCatalog(() => ({
  rightClickToPaste: {
    title: translate(
      'auto.components.settings.terminal.windows.search.f0b8448570',
      'Right-click to paste'
    ),
    description: translate(
      'auto.components.settings.terminal.windows.search.8ba875c132',
      'Right-click pastes the clipboard into the terminal. Use Ctrl+right-click to open the context menu.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.terminal.windows.search.e7d2793b03',
        'terminal'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.windows.search.e55186fe2b',
        'right click'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.windows.search.fcfa53920b',
        'paste'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.windows.search.4d09141a42',
        'context menu'
      )
    ]
  }
}))

export const getTerminalRightClickToPasteSearchEntry = createLocalizedCatalog(() =>
  Object.values(getTerminalRightClickToPasteEntriesByKey())
)

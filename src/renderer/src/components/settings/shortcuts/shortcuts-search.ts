import { isFloatingWorkspaceKeybindingActionId } from '../../../../../shared/settings/floating-workspace-cohort'
import { KEYBINDING_DEFINITIONS } from '../../../../../shared/keybindings/definitions'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { localizeKeybindingDefinition } from './keybinding-title-copy'

export const getTerminalShortcutPolicySearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate('auto.components.settings.shortcuts.search.d6b5c7dd6d', 'Terminal shortcuts'),
    description: translate(
      'auto.components.settings.shortcuts.search.ebd7d81e1d',
      'Choose who handles a shortcut when both Orca and the terminal use it.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.shortcuts.search.ca6a0c2df7', 'shortcut'],
      ['auto.components.settings.shortcuts.search.0ecba9aa5f', 'keyboard'],
      ['auto.components.settings.shortcuts.search.7e3fc707aa', 'terminal'],
      ['auto.components.settings.shortcuts.search.7f1b38f59a', 'tui'],
      ['auto.components.settings.shortcuts.search.f1adebbe8c', 'shell'],
      ['auto.components.settings.shortcuts.search.0f8cb15582', 'agent'],
      ['auto.components.settings.shortcuts.search.0ecfc47434', 'conflict'],
      ['auto.components.settings.shortcuts.search.afda131738', 'orca first'],
      ['auto.components.settings.shortcuts.search.4811a8264a', 'terminal first']
    ])
  })
)

export const getAlwaysShowIndexShortcutHintsSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.shortcuts.search.alwaysShowIndexShortcutHints.title',
      'Always show workspace and tab shortcuts'
    ),
    description: translate(
      'auto.components.settings.shortcuts.search.alwaysShowIndexShortcutHints.description',
      'Label the first nine workspaces and tabs with the shortcut that selects them, instead of only while you hold its modifier keys.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.shortcuts.search.ca6a0c2df7', 'shortcut'],
      ['auto.components.settings.shortcuts.search.alwaysShowIndexShortcutHints.hint', 'hint'],
      ['auto.components.settings.shortcuts.search.alwaysShowIndexShortcutHints.number', 'number'],
      ['auto.components.settings.shortcuts.search.alwaysShowIndexShortcutHints.digit', 'digit'],
      ['auto.components.settings.shortcuts.search.alwaysShowIndexShortcutHints.badge', 'badge'],
      ['auto.components.settings.shortcuts.search.alwaysShowIndexShortcutHints.label', 'label'],
      ['auto.components.settings.shortcuts.search.alwaysShowIndexShortcutHints.tab', 'tab'],
      [
        'auto.components.settings.shortcuts.search.alwaysShowIndexShortcutHints.workspace',
        'workspace'
      ]
    ])
  })
)

const getShortcutDefinitionSearchEntries = createLocalizedCatalog(() =>
  KEYBINDING_DEFINITIONS.map(localizeKeybindingDefinition).map((item) => ({
    actionId: item.id,
    searchEntry: {
      title: item.title,
      description: translate(
        'auto.components.settings.shortcuts.search.groupShortcut',
        '{{value0}} shortcut',
        { value0: item.group }
      ),
      keywords: [...item.searchKeywords]
    }
  }))
)

export function getShortcutsPaneSearchEntries(options?: {
  includeManagedBrowser?: boolean
  includeMobileEmulator?: boolean
  /** Fail-closed: inactive floating actions have no rows, so search must not find them. */
  includeFloatingWorkspace?: boolean
  /** New profiles have no Workspace board, so its shortcut is neither listed nor found. */
  includeWorkspaceBoard?: boolean
}): SettingsSearchEntry[] {
  const includeManagedBrowser = options?.includeManagedBrowser !== false
  const includeMobileEmulator = options?.includeMobileEmulator !== false
  const includeFloatingWorkspace = options?.includeFloatingWorkspace === true
  const includeWorkspaceBoard = options?.includeWorkspaceBoard !== false
  return [
    ...getShortcutDefinitionSearchEntries()
      .filter(
        ({ actionId }) =>
          (includeManagedBrowser ||
            (actionId !== 'tab.newBrowser' && actionId !== 'tab.newBrowserSplitRight')) &&
          (includeMobileEmulator || actionId !== 'tab.newSimulator') &&
          (includeFloatingWorkspace || !isFloatingWorkspaceKeybindingActionId(actionId)) &&
          (includeWorkspaceBoard || actionId !== 'workspace.openBoard')
      )
      .map(({ searchEntry }) => searchEntry),
    getTerminalShortcutPolicySearchEntry(),
    getAlwaysShowIndexShortcutHintsSearchEntry()
  ]
}

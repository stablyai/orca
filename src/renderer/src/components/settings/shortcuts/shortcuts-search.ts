import { isFloatingWorkspaceKeybindingActionId } from '../../../../../shared/settings/floating-workspace-cohort'
import { KEYBINDING_DEFINITIONS } from '../../../../../shared/keybindings/definitions'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { localizeKeybindingDefinition } from './keybinding-title-copy'

export const getTerminalShortcutPolicySearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.shortcuts.search.d6b5c7dd6d',
      'Shortcuts in terminal'
    ),
    description: translate(
      'auto.components.settings.shortcuts.search.ebd7d81e1d',
      'Choose whether Orca or the focused terminal wins when shortcuts overlap.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.shortcuts.search.ca6a0c2df7', 'shortcut'),
      ...translateSearchKeyword('auto.components.settings.shortcuts.search.0ecba9aa5f', 'keyboard'),
      ...translateSearchKeyword('auto.components.settings.shortcuts.search.7e3fc707aa', 'terminal'),
      ...translateSearchKeyword('auto.components.settings.shortcuts.search.7f1b38f59a', 'tui'),
      ...translateSearchKeyword('auto.components.settings.shortcuts.search.f1adebbe8c', 'shell'),
      ...translateSearchKeyword('auto.components.settings.shortcuts.search.0f8cb15582', 'agent'),
      ...translateSearchKeyword('auto.components.settings.shortcuts.search.0ecfc47434', 'conflict'),
      ...translateSearchKeyword(
        'auto.components.settings.shortcuts.search.afda131738',
        'orca first'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.shortcuts.search.4811a8264a',
        'terminal first'
      )
    ]
  })
)

export const getSearchShortcutOptInSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate('searchShortcutOptIn.searchTitle', 'Search shortcut'),
    description: translate(
      'searchShortcutOptIn.searchDescription',
      'Open Search with Cmd+K or Ctrl+K instead of clearing the terminal.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.shortcuts.search.ca6a0c2df7', 'shortcut'),
      ...translateSearchKeyword('auto.components.settings.shortcuts.search.0ecba9aa5f', 'keyboard'),
      ...translateSearchKeyword('searchShortcutOptIn.keywordSearch', 'search'),
      ...translateSearchKeyword('searchShortcutOptIn.keywordClear', 'clear'),
      ...translateSearchKeyword('searchShortcutOptIn.keywordPalette', 'palette')
    ]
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
  /** The Search shortcut row renders only for legacy search-cohort profiles. */
  includeSearchShortcutOffer?: boolean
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
    ...(options?.includeSearchShortcutOffer ? [getSearchShortcutOptInSearchEntry()] : [])
  ]
}

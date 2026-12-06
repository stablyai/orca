import { getEffectiveKeybindingsForDefinition } from '../../../../../shared/keybindings/effective'
import type {
  KeybindingActionId,
  KeybindingOverrides,
  TerminalShortcutPolicy
} from '../../../../../shared/keybindings/types'
import { hasOwnBindingOverride } from './keybinding-override-edits'
import type { ShortcutGroup } from './shortcut-groups'
import { getShortcutTerminalStatus } from './shortcut-terminal-status'
import {
  buildShortcutGlobalSearchMatcher,
  matchesShortcutFilter,
  matchesShortcutLocalSearch,
  normalizeShortcutLocalSearchQuery,
  type ShortcutFilter,
  type ShortcutRowsByGroup
} from './ShortcutFilterRail'
import type { Translate } from '../../../i18n/use-translate'

function isAgentDashboardAction(id: KeybindingActionId): boolean {
  return id === 'dashboard.toggle' || id === 'dashboard.closeTerminal'
}

export function buildShortcutRowVisibility(
  options: {
    groups: ShortcutGroup[]
    keybindings: KeybindingOverrides
    conflictByAction: Map<KeybindingActionId, string[]>
    terminalShortcutPolicy: TerminalShortcutPolicy
    platform: NodeJS.Platform
    managedBrowserCreationEnabled: boolean
    mobileEmulatorCreationEnabled: boolean
    agentDashboardEnabled: boolean
    settingsSearchQuery: string
    shortcutQuery: string
    shortcutFilter: ShortcutFilter
  },
  t?: Translate
): {
  filterCounts: Record<ShortcutFilter, number>
  shortcutRows: ShortcutRowsByGroup['rows']
  visibleShortcutCount: number
  visibleShortcutGroups: ShortcutRowsByGroup[]
} {
  const shortcutGroups = options.groups.map((group) => ({
    title: group.title,
    rows: group.items
      .filter(
        (item) =>
          (options.managedBrowserCreationEnabled ||
            (item.id !== 'tab.newBrowser' && item.id !== 'tab.newBrowserSplitRight')) &&
          (options.mobileEmulatorCreationEnabled || item.id !== 'tab.newSimulator') &&
          // Binding an experimental action while disabled would silently do nothing; a saved
          // chord still reserves its keys, so keep that row to let the user clear it.
          (options.agentDashboardEnabled ||
            !isAgentDashboardAction(item.id) ||
            getEffectiveKeybindingsForDefinition(item, options.platform, options.keybindings)
              .length > 0)
      )
      .map((item) => {
        const clearOnly = !options.agentDashboardEnabled && isAgentDashboardAction(item.id)
        const effective = getEffectiveKeybindingsForDefinition(
          item,
          options.platform,
          options.keybindings
        )
        return {
          item,
          groupTitle: group.title,
          effective,
          modified: hasOwnBindingOverride(options.keybindings, item.id),
          clearOnly,
          warnings: options.conflictByAction.get(item.id) ?? [],
          terminalStatus: getShortcutTerminalStatus(
            item,
            options.terminalShortcutPolicy,
            effective.length > 0 && !clearOnly,
            t
          )
        }
      })
  }))
  const shortcutRows = shortcutGroups.flatMap((group) => group.rows)
  const localQuery = normalizeShortcutLocalSearchQuery(options.shortcutQuery)
  const matchesGlobalSearch = buildShortcutGlobalSearchMatcher(
    shortcutRows,
    options.settingsSearchQuery
  )
  const matchesSearch = (row: ShortcutRowsByGroup['rows'][number]): boolean =>
    localQuery !== null &&
    matchesGlobalSearch(row) &&
    matchesShortcutLocalSearch(row, localQuery, options.platform)
  const baseVisibleRows = shortcutRows.filter(matchesSearch)
  const filterCounts: Record<ShortcutFilter, number> = {
    all: baseVisibleRows.length,
    modified: baseVisibleRows.filter((row) => row.modified).length,
    unassigned: baseVisibleRows.filter((row) => row.effective.length === 0).length,
    conflicts: baseVisibleRows.filter((row) => row.warnings.length > 0).length
  }
  const visibleShortcutGroups = shortcutGroups
    .map((group) => ({
      title: group.title,
      rows: group.rows.filter(
        (row) => matchesSearch(row) && matchesShortcutFilter(row, options.shortcutFilter)
      )
    }))
    .filter((group) => group.rows.length > 0)

  return {
    filterCounts,
    shortcutRows,
    visibleShortcutCount: visibleShortcutGroups.reduce((sum, group) => sum + group.rows.length, 0),
    visibleShortcutGroups
  }
}

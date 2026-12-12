import {
  findKeybindingConflictsForDefinitions,
  formatKeybindingList
} from '../../../../../shared/keybindings/formatting'
import type {
  KeybindingActionId,
  KeybindingDefinition,
  KeybindingOverrides
} from '../../../../../shared/keybindings/types'
import {
  findMacSystemHotkeyConflicts,
  type MacCapturedDigitChord
} from '../../../../../shared/keybindings/macos-symbolic-hotkeys'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { ActivePluginCommand } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { buildPluginCommandKeybindingDefinitions } from '@/lib/plugins/commands/plugin-command-keybindings'
import { buildOpenInKeybindingEntries } from '@/lib/files/os-open/open-in-keybindings'
import type { OpenInApplication } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { isPluginCommandInactiveFloatingWorkspaceAlias } from '@/lib/plugins/commands/plugin-command-floating-workspace'
import { isPluginCommandUnavailableBoardAlias } from '@/lib/plugins/commands/plugin-command-board-alias'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { disabledAgentTabActionIds, groupDefinitions, type ShortcutGroup } from './shortcut-groups'
import { inactiveFloatingWorkspaceActionIds } from '../../../../../shared/settings/floating-workspace-cohort'

export type ShortcutDefinitionCatalog = {
  groups: ShortcutGroup[]
  definitions: KeybindingDefinition[]
  definitionsByAction: Map<KeybindingActionId, KeybindingDefinition>
  ignoredConflictActionIds: KeybindingActionId[]
  conflictByAction: Map<KeybindingActionId, string[]>
}

export function buildShortcutDefinitionCatalog(
  options: {
    disabledTuiAgents: readonly TuiAgent[]
    pluginCommands: readonly ActivePluginCommand[]
    openInApplications?: readonly OpenInApplication[]
    keybindings: KeybindingOverrides
    platform: NodeJS.Platform
    macCapturedDigitChords?: readonly MacCapturedDigitChord[]
    missionControlConflictMessage: string
    floatingWorkspaceShortcutsActive: boolean
    /** Fail-open like the setting: only a profile stamped as new drops the board row. */
    workspaceBoardAvailable?: boolean
  },
  t: Translate = translate
): ShortcutDefinitionCatalog {
  // An inert floating alias never fires, so it gets no row and cannot block a chord here.
  const pluginDefinitions = buildPluginCommandKeybindingDefinitions(
    options.pluginCommands.filter(
      (command) =>
        !isPluginCommandInactiveFloatingWorkspaceAlias(
          command,
          options.floatingWorkspaceShortcutsActive
        ) &&
        // Likewise a board alias in a profile without the board.
        !isPluginCommandUnavailableBoardAlias(command, options.workspaceBoardAvailable !== false)
    )
  )
  const inactiveActionIds: readonly KeybindingActionId[] = [
    ...inactiveFloatingWorkspaceActionIds(options.floatingWorkspaceShortcutsActive),
    ...(options.workspaceBoardAvailable === false ? (['workspace.openBoard'] as const) : [])
  ]
  // Rows, conflicts and the live map agree: an inactive action is neither listed nor checked.
  const openInDefinitions = buildOpenInKeybindingEntries(options.openInApplications ?? []).map(
    (entry) => entry.definition
  )
  const groups = groupDefinitions(
    options.disabledTuiAgents,
    [...pluginDefinitions, ...openInDefinitions],
    inactiveActionIds
  )
  const definitions = groups.flatMap((group) => group.items)
  const definitionsByAction = new Map(definitions.map((definition) => [definition.id, definition]))
  const ignoredConflictActionIds = [
    ...disabledAgentTabActionIds(options.disabledTuiAgents),
    ...inactiveActionIds
  ]
  const conflictByAction = new Map<KeybindingActionId, string[]>()
  const conflicts = findKeybindingConflictsForDefinitions(
    definitions,
    options.platform,
    options.keybindings,
    {
      ignoredActionIds: ignoredConflictActionIds,
      // Plugin defaults can conflict with the static registry before any user customization.
      relevantActionIds: pluginDefinitions.map((definition) => definition.id),
      // Warn when main intercepts a custom chord before the renderer receives it.
      includeMainProcessInterception: true
    }
  )
  for (const conflict of conflicts) {
    const labels = conflict.actionIds
      .map((id) => definitionsByAction.get(id)?.title ?? id)
      .join(', ')
    for (const actionId of conflict.actionIds) {
      conflictByAction.set(actionId, [
        ...(conflictByAction.get(actionId) ?? []),
        t(
          'auto.components.settings.shortcutDefinitionCatalog.bindingConflict',
          '{{binding}} conflicts with {{actions}}.',
          {
            binding: formatKeybindingList([conflict.binding], options.platform),
            actions: labels
          }
        )
      ])
    }
  }
  const systemConflicts = findMacSystemHotkeyConflicts(
    definitions,
    options.platform,
    options.keybindings,
    options.macCapturedDigitChords ?? []
  )
  for (const conflict of systemConflicts) {
    if (ignoredConflictActionIds.includes(conflict.actionId)) {
      continue
    }
    conflictByAction.set(conflict.actionId, [
      ...(conflictByAction.get(conflict.actionId) ?? []),
      options.missionControlConflictMessage
    ])
  }
  return {
    groups,
    definitions,
    definitionsByAction,
    ignoredConflictActionIds,
    conflictByAction
  }
}

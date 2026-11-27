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
import { isPluginCommandInactiveFloatingWorkspaceAlias } from '@/lib/plugins/commands/plugin-command-floating-workspace'
import { getUnavailableKeybindingActionIds } from '../../../../../shared/keybindings/keybinding-feature-gates'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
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
    settings: Pick<GlobalSettings, 'experimentalAgentDashboardPopout'> | null
    pluginCommands: readonly ActivePluginCommand[]
    keybindings: KeybindingOverrides
    platform: NodeJS.Platform
    macCapturedDigitChords?: readonly MacCapturedDigitChord[]
    missionControlConflictMessage: string
    floatingWorkspaceShortcutsActive: boolean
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
        )
    )
  )
  const inactiveActionIds = inactiveFloatingWorkspaceActionIds(
    options.floatingWorkspaceShortcutsActive
  )
  // Rows, conflicts and the live map agree: an inactive action is neither listed nor checked.
  const groups = groupDefinitions(options.disabledTuiAgents, pluginDefinitions, inactiveActionIds)
  const definitions = groups.flatMap((group) => group.items)
  const definitionsByAction = new Map(definitions.map((definition) => [definition.id, definition]))
  // Switched-off features' chords no longer claim keys, so they must not block reuse either.
  const ignoredConflictActionIds = [
    ...disabledAgentTabActionIds(options.disabledTuiAgents),
    ...inactiveActionIds,
    ...getUnavailableKeybindingActionIds(options.settings)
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

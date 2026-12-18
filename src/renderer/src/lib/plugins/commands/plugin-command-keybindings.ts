import type { ActivePluginCommand } from '@/store/plugins/catalog/plugin-contribution-catalog'

import { keybindingMatchesDefinition } from '../../../../../shared/keybindings/matching'
import type {
  KeybindingDefinition,
  KeybindingMatchOptions,
  KeybindingInput,
  KeybindingOverrides,
  KeybindingActionId
} from '../../../../../shared/keybindings/types'
import {
  type fileSearchClaimsTextKey,
  textFieldClaimsActionKey
} from '../../keyboard/text-field-shortcut-policy'
import {
  isFloatingWorkspacePanelFocused,
  isFloatingWorkspaceTerminalInputTarget
} from '../../../components/floating-terminal/workspace/floating-workspace-terminal-actions'
import { matchFloatingWorkspacePanelChord } from '@/components/floating-terminal/shortcuts/floating-workspace-shortcut-policy'
import { translate } from '@/i18n/i18n'
import { pluginCommandKeybindingActionId } from '../../../../../shared/plugins/contributions/plugin-command-actions'
import { isWorkspaceScopedPluginContext } from '../../../../../shared/plugins/contributions/plugin-command-contribution'
import { isPluginCommandInactiveFloatingWorkspaceAlias } from './plugin-command-floating-workspace'

export function pluginCommandKeybindingDefinition(
  command: ActivePluginCommand
): KeybindingDefinition {
  const defaults = command.keybindings.map((keybinding) => keybinding.key)
  return {
    id: pluginCommandKeybindingActionId(command.pluginKey, command.id),
    title: `${command.title} — ${command.pluginName}`,
    group: translate('auto.lib.pluginCommandKeybindings.group', 'Plugins'),
    scope: 'global',
    searchKeywords: [
      'plugin',
      'shortcut',
      command.title.toLowerCase(),
      command.pluginName.toLowerCase()
    ],
    defaultBindings: { darwin: defaults, linux: defaults, win32: defaults }
  }
}

export function buildPluginCommandKeybindingDefinitions(
  commands: readonly ActivePluginCommand[]
): KeybindingDefinition[] {
  return commands.map(pluginCommandKeybindingDefinition)
}

export function findPluginCommandForKeybinding(
  commands: readonly ActivePluginCommand[],
  input: KeybindingInput,
  platform: NodeJS.Platform,
  overrides: KeybindingOverrides | undefined,
  hasActiveWorktree: boolean,
  options: KeybindingMatchOptions = {},
  floatingWorkspaceShortcutsActive = false
): ActivePluginCommand | null {
  let reconstructedMatch: ActivePluginCommand | null = null
  const rawOptions: KeybindingMatchOptions = { ...options, keyboardLayout: null }
  for (const command of commands) {
    if (isWorkspaceScopedPluginContext(command.context) && !hasActiveWorktree) {
      continue
    }
    if (isPluginCommandInactiveFloatingWorkspaceAlias(command, floatingWorkspaceShortcutsActive)) {
      continue
    }
    const definition = pluginCommandKeybindingDefinition(command)
    // Why: plugin chords obey the terminal shortcut policy and raw-claim yielding exactly as Orca's own app shortcuts do (#15642).
    if (keybindingMatchesDefinition(definition, input, platform, overrides, rawOptions)) {
      return command
    }
    if (
      reconstructedMatch === null &&
      keybindingMatchesDefinition(definition, input, platform, overrides, options)
    ) {
      reconstructedMatch = command
    }
  }
  return reconstructedMatch
}

export function globalShortcutTargetYields(
  input: KeybindingInput & Parameters<typeof fileSearchClaimsTextKey>[0],
  platform: NodeJS.Platform,
  overrides: KeybindingOverrides | undefined,
  options: KeybindingMatchOptions,
  actionId?: KeybindingActionId,
  floatingWorkspaceShortcutsActive = false
): boolean {
  return (
    textFieldClaimsActionKey(input, actionId) ||
    isFloatingWorkspaceTerminalInputTarget(input.target) ||
    (isFloatingWorkspacePanelFocused() &&
      matchFloatingWorkspacePanelChord(input, platform, null, overrides, options, options, {
        floatingWorkspaceShortcutsActive
      }) !== null)
  )
}

import type { ActivePluginCommand } from '@/store/plugins/catalog/plugin-contribution-catalog'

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
import {
  createPluginCommandKeybindingDefinition,
  pluginCommandMatchesChord
} from '../../../../../shared/plugins/contributions/plugin-command-chord-match'
import { isWorkspaceScopedPluginContext } from '../../../../../shared/plugins/contributions/plugin-command-contribution'
import { isPluginCommandInactiveFloatingWorkspaceAlias } from './plugin-command-floating-workspace'

export function pluginCommandKeybindingDefinition(
  command: ActivePluginCommand
): KeybindingDefinition {
  return createPluginCommandKeybindingDefinition(command, {
    title: `${command.title} — ${command.pluginName}`,
    group: translate('auto.lib.pluginCommandKeybindings.group', 'Plugins'),
    searchKeywords: [
      'plugin',
      'shortcut',
      command.title.toLowerCase(),
      command.pluginName.toLowerCase()
    ]
  })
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
  return (
    commands.find(
      (command) =>
        (hasActiveWorktree || !isWorkspaceScopedPluginContext(command.context)) &&
        !isPluginCommandInactiveFloatingWorkspaceAlias(command, floatingWorkspaceShortcutsActive) &&
        pluginCommandMatchesChord(command, input, platform, overrides, options)
    ) ?? null
  )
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

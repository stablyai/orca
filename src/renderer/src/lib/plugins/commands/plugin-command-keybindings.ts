import type { ActivePluginCommand } from '@/store/plugins/catalog/plugin-contribution-catalog'

import type {
  KeybindingDefinition,
  KeybindingMatchOptions,
  KeybindingInput,
  KeybindingOverrides,
  KeybindingActionId
} from '#shared/keybindings/types'
import {
  type fileSearchClaimsTextKey,
  textFieldClaimsActionKey
} from '../../keyboard/text-field-shortcut-policy'
import {
  isFloatingWorkspacePanelFocused,
  isFloatingWorkspaceTerminalInputTarget
} from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { matchFloatingWorkspacePanelChord } from '@/lib/keyboard/floating-workspace-shortcut-policy'
import { translate } from '@/i18n/i18n'
import {
  createPluginCommandKeybindingDefinition,
  pluginCommandMatchesChord
} from '#shared/plugins/contributions/plugin-command-chord-match'
import { isWorkspaceScopedPluginContext } from '#shared/plugins/contributions/plugin-command-contribution'
import { digitFromInput } from '#shared/keybindings/matching'
import { canClearFocusedNativeChat } from '@/store/native-chat/mounted-composers/native-chat-clear-target'
import { isPluginCommandInactiveFloatingWorkspaceAlias } from './plugin-command-floating-workspace'

function isPluginCommandUnavailableChatClearAlias(command: ActivePluginCommand): boolean {
  return (
    command.handler.type === 'built-in' &&
    command.handler.action === 'chat.clear' &&
    !canClearFocusedNativeChat()
  )
}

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
        !isPluginCommandUnavailableChatClearAlias(command) &&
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
  if (
    textFieldClaimsActionKey(input, actionId) ||
    isFloatingWorkspaceTerminalInputTarget(input.target)
  ) {
    return true
  }
  if (!isFloatingWorkspacePanelFocused()) {
    return false
  }
  const panelChord = matchFloatingWorkspacePanelChord(
    input,
    platform,
    null,
    overrides,
    options,
    options,
    { floatingWorkspaceShortcutsActive }
  )
  // Why: as in the window routers, a plugin chord on number-row punctuation outranks the panel's index jump.
  return (
    panelChord !== null && (panelChord.kind !== 'index' || digitFromInput(input, platform) !== null)
  )
}

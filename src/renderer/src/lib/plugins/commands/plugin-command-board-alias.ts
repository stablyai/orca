import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  useEditablePluginCommands,
  usePluginCommands,
  type ActivePluginCommand
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { isWorkspaceBoardAvailable } from '../../../../../shared/settings/workspace-board-availability'
import { inactiveFloatingWorkspaceActionIds } from '../../../../../shared/settings/floating-workspace-cohort'
import type { KeybindingActionId } from '../../../../../shared/keybindings/types'

type PluginCommandHandlerShape = {
  handler?: { type: 'built-in'; action: string } | { type: 'worker' }
}

/** A plugin command that only runs the Workspace board, in a profile that has no board. */
export function isPluginCommandUnavailableBoardAlias(
  command: PluginCommandHandlerShape,
  workspaceBoardAvailable: boolean
): boolean {
  return (
    !workspaceBoardAvailable &&
    command.handler?.type === 'built-in' &&
    command.handler.action === 'workspace.openBoard'
  )
}

/** Actions whose saved chords do nothing here: a plugin taking that chord replaces nothing the user can press. */
export function boardAwareInactiveActionIds(
  floatingWorkspaceShortcutsActive: boolean,
  workspaceBoardAvailable: boolean
): readonly KeybindingActionId[] {
  const floating = inactiveFloatingWorkspaceActionIds(floatingWorkspaceShortcutsActive)
  return workspaceBoardAvailable ? floating : [...floating, 'workspace.openBoard']
}

export function useWorkspaceBoardAvailable(): boolean {
  return useAppStoreKey('settings', (settings) => isWorkspaceBoardAvailable(settings))
}

function useWithoutBoardAliases(commands: ActivePluginCommand[]): ActivePluginCommand[] {
  const available = useWorkspaceBoardAvailable()
  return useMemo(
    () =>
      available
        ? commands
        : commands.filter((command) => !isPluginCommandUnavailableBoardAlias(command, false)),
    [available, commands]
  )
}

/** Live plugin commands; board aliases are left out where the board does not exist. */
export function useRunnablePluginCommands(): ActivePluginCommand[] {
  return useWithoutBoardAliases(usePluginCommands())
}

/** Editable plugin commands; board aliases get no Shortcuts row where the board does not exist. */
export function useEditableRunnablePluginCommands(): ActivePluginCommand[] {
  return useWithoutBoardAliases(useEditablePluginCommands())
}

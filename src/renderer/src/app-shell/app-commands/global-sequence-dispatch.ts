import {
  collectActiveKeybindingSequences,
  type KeybindingSequenceMatcher
} from '#shared/keybindings/sequence-matcher'
import type { KeybindingActionId } from '#shared/keybindings/types'
import { localizedKeybindingTitle } from '@/components/settings/shortcuts/keybinding-title-copy'
import { dispatchDictationControl } from '@/components/dictation/dictation-control-events'
import { switchRecentTabFromShortcut } from '@/app-shell/ipc-events/session-tabs/tab-lifecycle-ipc-bridge'
import { getKeybindingContext } from '@/lib/app-commands/app-command-input'
import {
  runSequenceAction,
  setPendingKeybindingSequence,
  type SequenceActionRunner
} from '@/lib/keyboard/keybinding-sequence-state'
import { runPluginCommandFromKeybinding } from '@/lib/plugins/commands/plugin-command-execution'
import { buildPluginCommandKeybindingDefinitions } from '@/lib/plugins/commands/plugin-command-keybindings'
import { useAppStore } from '@/store/index'
import { createAppCommandHandlers, type AppShortcutState } from './app-command-handlers'
import { openNewWorkspaceFromShortcut } from './new-workspace-command'
import { toggleQuickOpenFromShortcut } from './quick-open-command'
import {
  openSettingsFromShortcut,
  toggleFloatingTerminalFromShortcut,
  toggleLeftSidebarFromShortcut,
  toggleRightSidebarFromShortcut,
  toggleWorktreePaletteFromShortcut
} from './settings-sidebar-ipc-bridge'
import { shortcutDispatchInputFromKeyDown } from './shortcut-dispatch-input'
import {
  navigateWorktreeHistoryFromShortcut,
  openTasksFromShortcut,
  openWorkspaceBoardFromShortcut,
  toggleAgentDashboardFromWindowShortcut,
  toggleQuickCommandsMenuFromShortcut
} from './workspace-shortcut-ipc-bridge'

export function createGlobalSequenceActionRunner(
  readShortcutState: () => AppShortcutState
): SequenceActionRunner {
  return (actionId: KeybindingActionId): boolean => {
    const state = readShortcutState()
    const pluginMatch = state.pluginCommands.find((command) => `plugin:${command.id}` === actionId)
    if (pluginMatch) {
      runPluginCommandFromKeybinding(pluginMatch)
      return true
    }
    const appHandler = createAppCommandHandlers(state, undefined, 'app').get(actionId)
    if (appHandler) {
      return appHandler()
    }
    const windowActionRunners = new Map<KeybindingActionId, () => boolean>([
      [
        'app.settings',
        () => {
          openSettingsFromShortcut()
          return true
        }
      ],
      [
        'worktree.palette',
        () => {
          toggleWorktreePaletteFromShortcut()
          return true
        }
      ],
      [
        'floatingTerminal.toggle',
        () => {
          if (!state.floatingWorkspaceShortcutsActive) {
            return false
          }
          toggleFloatingTerminalFromShortcut()
          return true
        }
      ],
      [
        'sidebar.left.toggle',
        () => {
          toggleLeftSidebarFromShortcut()
          return true
        }
      ],
      [
        'sidebar.right.toggle',
        () => {
          toggleRightSidebarFromShortcut()
          return true
        }
      ],
      [
        'worktree.quickOpen',
        () => {
          toggleQuickOpenFromShortcut(useAppStore.getState())
          return true
        }
      ],
      [
        'tab.openQuickCommandsMenu',
        () => {
          toggleQuickCommandsMenuFromShortcut()
          return true
        }
      ],
      [
        'workspace.create',
        () => {
          openNewWorkspaceFromShortcut(useAppStore.getState())
          return true
        }
      ],
      [
        'workspace.openBoard',
        () => {
          openWorkspaceBoardFromShortcut()
          return true
        }
      ],
      [
        'view.tasks',
        () => {
          openTasksFromShortcut()
          return true
        }
      ],
      [
        'dashboard.toggle',
        () => {
          toggleAgentDashboardFromWindowShortcut()
          return true
        }
      ],
      [
        'tab.previousRecent',
        () => {
          switchRecentTabFromShortcut()
          return true
        }
      ],
      [
        'worktree.history.back',
        () => {
          navigateWorktreeHistoryFromShortcut('back')
          return true
        }
      ],
      [
        'worktree.history.forward',
        () => {
          navigateWorktreeHistoryFromShortcut('forward')
          return true
        }
      ],
      [
        'voice.dictation',
        () => {
          dispatchDictationControl('toggle')
          return true
        }
      ]
    ])
    return windowActionRunners.get(actionId)?.() ?? false
  }
}

export function createGlobalSequenceKeyDownHandler(args: {
  sequenceMatcher: KeybindingSequenceMatcher
  shortcutPlatform: NodeJS.Platform
  readShortcutState: () => AppShortcutState
}): (event: KeyboardEvent) => void {
  const { sequenceMatcher, shortcutPlatform, readShortcutState } = args
  return (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing || event.key === 'Process' || event.repeat) {
      return
    }
    if (
      event.target instanceof Element &&
      event.target.closest('[data-shortcut-recorder-active]') !== null
    ) {
      return
    }
    const state = readShortcutState()
    const context = getKeybindingContext(event.target)
    const pluginDefinitions = buildPluginCommandKeybindingDefinitions(state.pluginCommands)
    const entries = collectActiveKeybindingSequences({
      platform: shortcutPlatform,
      overrides: state.keybindings,
      matchOptions: { context, terminalShortcutPolicy: state.terminalShortcutPolicy },
      extraDefinitions: pluginDefinitions,
      resolveTitle: localizedKeybindingTitle,
      isActionActive: (actionId) =>
        state.floatingWorkspaceShortcutsActive ||
        (actionId !== 'floatingTerminal.toggle' &&
          actionId !== 'floatingWorkspace.maximize' &&
          actionId !== 'floatingWorkspace.minimize')
    })
    const stepResult = sequenceMatcher.step(
      shortcutDispatchInputFromKeyDown(event),
      entries,
      shortcutPlatform,
      context
    )
    if (stepResult.type === 'pass') {
      return
    }
    if (stepResult.type === 'ignore-modifier') {
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    if (stepResult.type === 'pending') {
      event.preventDefault()
      event.stopImmediatePropagation()
      setPendingKeybindingSequence(stepResult.snapshot, () => {
        sequenceMatcher.reset()
      })
      return
    }
    if (stepResult.type === 'cancelled') {
      setPendingKeybindingSequence(null)
      if (!stepResult.passthroughToTerminal) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
      return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    setPendingKeybindingSequence(null)
    runSequenceAction(stepResult.actionId)
  }
}

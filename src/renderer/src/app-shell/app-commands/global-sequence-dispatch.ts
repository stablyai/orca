import {
  collectActiveKeybindingSequences,
  type KeybindingSequenceMatcher
} from '#shared/keybindings/sequence-matcher'
import type { KeybindingActionId } from '#shared/keybindings/types'
import { dispatchTerminalZoom } from '@/app-shell/chrome/zoom-dispatch'
import { localizedKeybindingTitle } from '@/components/settings/shortcuts/keybinding-title-copy'
import { dispatchDictationControl } from '@/components/dictation/dictation-control-events'
import { switchRecentTabFromShortcut } from '@/app-shell/ipc-events/session-tabs/tab-lifecycle-ipc-bridge'
import { getKeybindingContext } from '@/lib/app-commands/app-command-input'
import {
  hasSequenceActionRunner,
  runSequenceAction,
  setPendingKeybindingSequence,
  type SequenceActionContext,
  type SequenceActionRegistration
} from '@/lib/keyboard/keybinding-sequence-state'
import { runPluginCommandFromKeybinding } from '@/lib/plugins/commands/plugin-command-execution'
import {
  buildPluginCommandKeybindingDefinitions,
  globalShortcutTargetYields
} from '@/lib/plugins/commands/plugin-command-keybindings'
import { useAppStore } from '@/store/index'
import { isFloatingWorkspaceKeyTarget } from '@/store/workspaces/floating/floating-workspace-terminal-actions'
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

const WINDOW_SEQUENCE_ACTION_IDS = new Set<KeybindingActionId>([
  'app.settings',
  'app.forceReload',
  'worktree.palette',
  'floatingTerminal.toggle',
  'sidebar.left.toggle',
  'sidebar.right.toggle',
  'worktree.quickOpen',
  'tab.openQuickCommandsMenu',
  'workspace.create',
  'workspace.openBoard',
  'view.tasks',
  'dashboard.toggle',
  'tab.previousRecent',
  'worktree.history.back',
  'worktree.history.forward',
  'voice.dictation',
  'zoom.in',
  'zoom.out',
  'zoom.reset'
])

function runWindowSequenceAction(actionId: KeybindingActionId, state: AppShortcutState): boolean {
  const windowActionRunners = new Map<KeybindingActionId, () => boolean>([
    [
      'app.settings',
      () => {
        openSettingsFromShortcut()
        return true
      }
    ],
    [
      'app.forceReload',
      () => {
        void window.api.app.reload()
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
    ],
    [
      'zoom.in',
      () => {
        dispatchTerminalZoom('in')
        return true
      }
    ],
    [
      'zoom.out',
      () => {
        dispatchTerminalZoom('out')
        return true
      }
    ],
    [
      'zoom.reset',
      () => {
        dispatchTerminalZoom('reset')
        return true
      }
    ]
  ])
  return windowActionRunners.get(actionId)?.() ?? false
}

export function createGlobalSequenceActionRunner(
  readShortcutState: () => AppShortcutState
): SequenceActionRegistration {
  const canRun = (actionId: KeybindingActionId): boolean => {
    const state = readShortcutState()
    if (
      !state.floatingWorkspaceShortcutsActive &&
      (actionId === 'floatingTerminal.toggle' ||
        actionId === 'floatingWorkspace.maximize' ||
        actionId === 'floatingWorkspace.minimize')
    ) {
      return false
    }
    if (state.pluginCommands.some((command) => `plugin:${command.id}` === actionId)) {
      return true
    }
    if (WINDOW_SEQUENCE_ACTION_IDS.has(actionId)) {
      return true
    }
    return createAppCommandHandlers(state, undefined, 'app').has(actionId)
  }

  return {
    canRun,
    run: (actionId) => {
      const state = readShortcutState()
      const pluginMatch = state.pluginCommands.find(
        (command) => `plugin:${command.id}` === actionId
      )
      if (pluginMatch) {
        runPluginCommandFromKeybinding(pluginMatch)
        return true
      }
      const appHandler = createAppCommandHandlers(state, undefined, 'app').get(actionId)
      if (appHandler) {
        return appHandler()
      }
      return runWindowSequenceAction(actionId, state)
    }
  }
}

export function createGlobalSequenceKeyDownHandler(args: {
  sequenceMatcher: KeybindingSequenceMatcher
  shortcutPlatform: NodeJS.Platform
  readShortcutState: () => AppShortcutState
}): (event: KeyboardEvent) => void {
  const { sequenceMatcher, shortcutPlatform, readShortcutState } = args
  return (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing || event.key === 'Process') {
      return
    }
    if (
      event.target instanceof Element &&
      event.target.closest('[data-shortcut-recorder-active]') !== null
    ) {
      return
    }
    // Suppress auto-repeat while waiting for the next chord so held prefixes never leak to xterm.
    if (event.repeat) {
      if (sequenceMatcher.isPending()) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
      return
    }
    const state = readShortcutState()
    const context = getKeybindingContext(event.target)
    const dispatchInput = shortcutDispatchInputFromKeyDown(event)
    const matchOptions = { context, terminalShortcutPolicy: state.terminalShortcutPolicy }
    const actionContext: SequenceActionContext = {
      target: event.target,
      floatingWorkspaceFocused: isFloatingWorkspaceKeyTarget(event.target)
    }
    const wasPending = sequenceMatcher.isPending()
    const pluginDefinitions = buildPluginCommandKeybindingDefinitions(state.pluginCommands)
    const entries = collectActiveKeybindingSequences({
      platform: shortcutPlatform,
      overrides: state.keybindings,
      matchOptions,
      extraDefinitions: pluginDefinitions,
      resolveTitle: localizedKeybindingTitle,
      isActionActive: (actionId) => {
        if (!hasSequenceActionRunner(actionId, actionContext)) {
          return false
        }
        // Respect text-field ownership before claiming a sequence's first chord (e.g. Ctrl+X Cut).
        if (
          !wasPending &&
          globalShortcutTargetYields(
            dispatchInput,
            shortcutPlatform,
            state.keybindings,
            matchOptions,
            actionId,
            state.floatingWorkspaceShortcutsActive
          )
        ) {
          return false
        }
        return true
      }
    })
    const stepResult = sequenceMatcher.step(dispatchInput, entries, shortcutPlatform, context)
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
      setPendingKeybindingSequence(
        stepResult.snapshot,
        () => {
          sequenceMatcher.reset()
        },
        actionContext
      )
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
    runSequenceAction(stepResult.actionId, actionContext)
  }
}

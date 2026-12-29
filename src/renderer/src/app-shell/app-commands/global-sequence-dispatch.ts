import { WINDOW_SEQUENCE_ACTION_IDS } from '#shared/keybindings/sequence-actions'
import {
  collectActiveKeybindingSequences,
  type KeybindingSequenceMatcher
} from '#shared/keybindings/sequence-matcher'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { pluginCommandKeybindingActionId } from '#shared/plugins/contributions/plugin-command-actions'
import { isWorkspaceScopedPluginContext } from '#shared/plugins/contributions/plugin-command-contribution'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import {
  shortcutProducesText,
  textInputOwnsComposition
} from '#shared/keybindings/text-input-shortcut-policy'
import type {
  KeybindingActionId,
  KeybindingMatchOptions,
  KeybindingOverrides
} from '#shared/keybindings/types'
import { dispatchTerminalZoom } from '@/app-shell/chrome/zoom-dispatch'
import { localizedKeybindingTitle } from '@/components/settings/shortcuts/keybinding-title-copy'
import { dispatchDictationControl } from '@/components/dictation/dictation-control-events'
import {
  getKeybindingContext,
  type ShortcutDispatchInput
} from '@/lib/app-commands/app-command-input'
import {
  cancelPendingKeybindingSequence,
  getPendingKeybindingSequenceContext,
  hasSequenceActionRunner,
  runSequenceAction,
  setPendingKeybindingSequence,
  type SequenceActionContext,
  type SequenceActionRegistration
} from '@/lib/keyboard/keybinding-sequence-state'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { runPluginCommandFromKeybinding } from '@/lib/plugins/commands/plugin-command-execution'
import { isPluginCommandInactiveFloatingWorkspaceAlias } from '@/lib/plugins/commands/plugin-command-floating-workspace'
import {
  buildPluginCommandKeybindingDefinitions,
  globalShortcutTargetYields
} from '@/lib/plugins/commands/plugin-command-keybindings'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { useAppStore } from '@/store/index'
import {
  isFloatingWorkspaceKeyTarget,
  isFloatingWorkspaceTerminalInputTarget
} from '@/store/workspaces/floating/floating-workspace-terminal-actions'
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

const EDITOR_SEQUENCE_ACTION_IDS = new Set<KeybindingActionId>([
  'editor.save',
  'editor.toggleWordWrap',
  'editor.toggleChangesView'
])

const FLOATING_TERMINAL_SEQUENCE_ACTION_IDS = new Set<KeybindingActionId>([
  'tab.newTerminal',
  'tab.newBrowser',
  'tab.newMarkdown',
  'tab.reopenClosed',
  'tab.close',
  'tab.previousRecent',
  'tab.nextSameType',
  'tab.previousSameType',
  'tab.nextAllTypes',
  'tab.previousAllTypes',
  'tab.nextTerminal',
  'tab.previousTerminal',
  'tab.moveRight',
  'tab.moveLeft',
  'floatingTerminal.toggle',
  'zoom.in',
  'zoom.out',
  'zoom.reset'
])

const EDITOR_SURFACE_SELECTOR =
  '.monaco-editor, .monaco-diff-editor, .diff-editor, .rich-markdown-editor, .rich-markdown-editor-shell, [data-editor-monaco-surface="true"]'
const EDITOR_EMBEDDED_INPUT_SELECTOR = '.find-widget, .monaco-inputbox, .github-markdown-composer'

export function isEditorSurfaceTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false
  }
  if (target.closest(EDITOR_EMBEDDED_INPUT_SELECTOR) !== null) {
    return false
  }
  return target.closest(EDITOR_SURFACE_SELECTOR) !== null
}

/** Route sequence prefix ownership by feature so editor and floating-terminal sequences can start while unrelated global actions still yield. */
export function sequenceActionTargetYields(args: {
  input: ShortcutDispatchInput
  platform: NodeJS.Platform
  overrides: KeybindingOverrides | undefined
  matchOptions: KeybindingMatchOptions
  actionId: KeybindingActionId
  floatingWorkspaceShortcutsActive: boolean
}): boolean {
  const { input, platform, overrides, matchOptions, actionId, floatingWorkspaceShortcutsActive } =
    args
  if (EDITOR_SEQUENCE_ACTION_IDS.has(actionId)) {
    if (isEditorSurfaceTarget(input.target)) {
      return textInputOwnsComposition(input) || shortcutProducesText(input, platform)
    }
    return textFieldClaimsActionKey(input, actionId)
  }
  if (isFloatingWorkspaceTerminalInputTarget(input.target)) {
    return !actionId.startsWith('terminal.') && !FLOATING_TERMINAL_SEQUENCE_ACTION_IDS.has(actionId)
  }
  return globalShortcutTargetYields(
    input,
    platform,
    overrides,
    matchOptions,
    actionId,
    floatingWorkspaceShortcutsActive
  )
}

function runWindowSequenceAction(
  actionId: KeybindingActionId,
  state: AppShortcutState,
  context: SequenceActionContext
): boolean {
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
        if (isModalBackdropShown()) {
          return false
        }
        dispatchWorkspaceTabCommand({
          type: 'previous-recent',
          floatingPanelOwned: context.floatingWorkspaceFocused
        })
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
  readShortcutState: (target: EventTarget | null) => AppShortcutState
): SequenceActionRegistration {
  const findPlugin = (state: AppShortcutState, actionId: KeybindingActionId) =>
    state.pluginCommands.find(
      (command) =>
        pluginCommandKeybindingActionId(command.pluginKey, command.id) === actionId &&
        (state.activeWorktreeId || !isWorkspaceScopedPluginContext(command.context)) &&
        !isPluginCommandInactiveFloatingWorkspaceAlias(
          command,
          state.floatingWorkspaceShortcutsActive
        )
    )
  const canRun = (actionId: KeybindingActionId, context: SequenceActionContext): boolean => {
    const state = readShortcutState(context.target)
    if (
      !state.floatingWorkspaceShortcutsActive &&
      (actionId === 'floatingTerminal.toggle' ||
        actionId === 'floatingWorkspace.maximize' ||
        actionId === 'floatingWorkspace.minimize')
    ) {
      return false
    }
    if (actionId.startsWith('plugin:')) {
      return Boolean(findPlugin(state, actionId))
    }
    if (actionId === 'tab.previousRecent') {
      return !isModalBackdropShown()
    }
    return WINDOW_SEQUENCE_ACTION_IDS.has(actionId)
  }

  return {
    canRun,
    run: (actionId, context) => {
      const state = readShortcutState(context.target)
      const pluginMatch = findPlugin(state, actionId)
      if (pluginMatch) {
        runPluginCommandFromKeybinding(pluginMatch)
        return true
      }
      const appHandler = createAppCommandHandlers(state, undefined, 'app').get(actionId)
      if (appHandler) {
        return appHandler()
      }
      return runWindowSequenceAction(actionId, state, context)
    }
  }
}

export function createGlobalSequenceKeyDownHandler(args: {
  sequenceMatcher: KeybindingSequenceMatcher
  shortcutPlatform: NodeJS.Platform
  readShortcutState: (target: EventTarget | null) => AppShortcutState
}): (event: KeyboardEvent) => void {
  const { sequenceMatcher, shortcutPlatform, readShortcutState } = args
  return (event: KeyboardEvent): void => {
    const wasPending = sequenceMatcher.isPending()
    const pendingContext = getPendingKeybindingSequenceContext()
    if (
      wasPending &&
      (event.target !== pendingContext.target || pendingContext.isCurrent?.() === false)
    ) {
      cancelPendingKeybindingSequence()
      return
    }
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
    const state = readShortcutState(event.target)
    const context = getKeybindingContext(event.target)
    const dispatchInput = shortcutDispatchInputFromKeyDown(event)
    const matchOptions = { context, terminalShortcutPolicy: state.terminalShortcutPolicy }
    const actionContext: SequenceActionContext = wasPending
      ? pendingContext
      : {
          target: event.target,
          floatingWorkspaceFocused: isFloatingWorkspaceKeyTarget(event.target)
        }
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
        // Respect feature-aware target ownership before claiming a sequence's first chord.
        if (
          !wasPending &&
          sequenceActionTargetYields({
            input: dispatchInput,
            platform: shortcutPlatform,
            overrides: state.keybindings,
            matchOptions,
            actionId,
            floatingWorkspaceShortcutsActive: state.floatingWorkspaceShortcutsActive
          })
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
      if (!wasPending) {
        const worktreeId = actionContext.floatingWorkspaceFocused
          ? FLOATING_TERMINAL_WORKTREE_ID
          : state.activeWorktreeId
        const readTab = () => (worktreeId ? useAppStore.getState().getActiveTab(worktreeId) : null)
        const initialTab = readTab()
        const target = event.target
        actionContext.isCurrent = () => {
          const tab = readTab()
          return (
            tab?.id === initialTab?.id &&
            tab?.entityId === initialTab?.entityId &&
            (!(target instanceof Element) || target === document.activeElement)
          )
        }
      }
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
      const paste =
        context === 'terminal' &&
        keybindingMatchesAction(
          'terminal.paste',
          dispatchInput,
          shortcutPlatform,
          state.keybindings,
          matchOptions
        )
      if (!stepResult.passthroughToTerminal && !paste) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
      return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    setPendingKeybindingSequence(null)
    runSequenceAction(stepResult.actionId, actionContext, event)
  }
}

import { isLinkEditorShortcut } from '@/components/editor/rich-markdown/links/rich-markdown-link-editor-shortcut'
import {
  isEventTargetInsideFloatingWorkspacePanel,
  isFloatingWorkspaceKeyTarget
} from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { dispatchDictationControl } from '@/components/dictation/dictation-control-events'
import type { AppShortcutState } from '@/app-shell/app-commands/app-command-handlers'
import { getKeybindingContext } from '@/lib/app-commands/app-command-input'
import { useAppStore } from '@/store/index'
import type { ActivePluginCommand } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { shortcutPlatform } from '@/app-shell/chrome/app-window-chrome'
import { KEYBINDING_DEFINITIONS } from '../../../../shared/keybindings/definitions'
import {
  isKeybindingInterceptedByMainProcess,
  normalizeTerminalShortcutPolicy
} from '../../../../shared/keybindings/effective'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import type { DetectedDoubleTap } from '../../../../shared/keybindings/modifier-double-tap-detector'
import {
  textInputOwnsComposition,
  type TextShortcutInput
} from '../../../../shared/keybindings/text-input-shortcut-policy'
import type { KeybindingActionId, KeybindingContext } from '../../../../shared/keybindings/types'
import { resolveWindowShortcutDispatch } from '../../../../shared/keybindings/window-shortcut-dispatch'
import {
  getWindowShortcutActionId,
  isPunctuationIndexJump,
  matchesRecentTabSwitcherChord,
  resolveWindowShortcutAction,
  windowShortcutActionCapturesTerminal,
  type WindowShortcutAction
} from '../../../../shared/keybindings/window-shortcut-policy'
import { findPluginCommandForKeybinding } from '@/lib/plugins/commands/plugin-command-keybindings'
import { runPluginCommandFromKeybinding } from '@/lib/plugins/commands/plugin-command-execution'
import { createBareOrShiftOnlyKeybindingMatcher } from '@/hooks/app-commands/global-keybinding-fast-path'
import {
  jumpToTabIndexFromShortcut,
  jumpToWorktreeIndexFromShortcut,
  navigateWorktreeHistoryFromShortcut,
  openTasksFromShortcut,
  openWorkspaceBoardFromShortcut,
  toggleAgentDashboardFromWindowShortcut,
  toggleQuickCommandsMenuFromShortcut
} from './workspace-shortcut-ipc-bridge'
import {
  openSettingsFromShortcut,
  toggleFloatingTerminalFromShortcut,
  toggleLeftSidebarFromShortcut,
  toggleRightSidebarFromShortcut,
  toggleWorktreePaletteFromShortcut
} from './settings-sidebar-ipc-bridge'
import { switchRecentTabFromShortcut } from '@/app-shell/ipc-events/session-tabs/tab-lifecycle-ipc-bridge'
import { openNewWorkspaceFromShortcut } from './new-workspace-command'
import { toggleQuickOpenFromShortcut } from './quick-open-command'

type RoutedWindowShortcutAction = Exclude<WindowShortcutAction, { type: 'forceReload' | 'zoom' }>

const WINDOW_SHORTCUT_ACTION_IDS: readonly KeybindingActionId[] = [
  ...KEYBINDING_DEFINITIONS.filter(isKeybindingInterceptedByMainProcess).map(({ id }) => id),
  'voice.dictation'
]
const NO_PLUGIN_COMMANDS: readonly ActivePluginCommand[] = []

/** The renderer side of main's sendResolvedWindowShortcutAction: the same handlers its ui:* events run. */
function runWindowShortcutAction(
  action: RoutedWindowShortcutAction,
  preferBrowserAddressBar: boolean
): void {
  switch (action.type) {
    case 'openSettings':
      return openSettingsFromShortcut()
    case 'toggleWorktreePalette':
      return toggleWorktreePaletteFromShortcut()
    case 'toggleFloatingTerminal':
      return toggleFloatingTerminalFromShortcut()
    case 'toggleLeftSidebar':
      return toggleLeftSidebarFromShortcut()
    case 'toggleRightSidebar':
      return toggleRightSidebarFromShortcut(
        preferBrowserAddressBar ? { preferBrowserAddressBar } : undefined
      )
    case 'toggleQuickOpen':
      return toggleQuickOpenFromShortcut(useAppStore.getState())
    case 'toggleQuickCommandsMenu':
      return toggleQuickCommandsMenuFromShortcut()
    case 'openNewWorkspace':
      return openNewWorkspaceFromShortcut(useAppStore.getState(), action.startInChat)
    case 'openWorkspaceBoard':
      return openWorkspaceBoardFromShortcut()
    case 'openTasks':
      return openTasksFromShortcut()
    case 'toggleAgentDashboard':
      return toggleAgentDashboardFromWindowShortcut()
    case 'switchRecentTab':
      return switchRecentTabFromShortcut()
    case 'jumpToWorktreeIndex':
      return jumpToWorktreeIndexFromShortcut(action.index)
    case 'jumpToTabIndex':
      return jumpToTabIndexFromShortcut(action.index)
    case 'worktreeHistoryNavigate':
      return navigateWorktreeHistoryFromShortcut(action.direction)
    case 'dictationKeyDown':
      return dispatchDictationControl('toggle')
  }
}

// TipTap owns bare Mod+B and Mod+K; modifier variants stay app shortcuts.
function markdownEditorOwnsShortcut(event: KeyboardEvent): boolean {
  if (
    event.shiftKey ||
    event.altKey ||
    !(event.target instanceof Element) ||
    event.target.closest('.rich-markdown-editor') === null
  ) {
    return false
  }
  const isMac = shortcutPlatform === 'darwin'
  const primaryOnly = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  return (primaryOnly && event.code === 'KeyB') || isLinkEditorShortcut(event, shortcutPlatform)
}

type ShortcutState = Pick<
  AppShortcutState,
  | 'keybindings'
  | 'terminalShortcutPolicy'
  | 'terminalFirstShortcutExceptions'
  | 'floatingWorkspaceShortcutsActive'
  | 'pluginCommands'
>

type SecondaryWindowShortcutRouter = (
  event: KeyboardEvent,
  detected: DetectedDoubleTap | null,
  state: ShortcutState
) => void

/** Secondary windows have no main before-input-event router, so they resolve main's allowlist here, ahead of every owner. */
export function createSecondaryWindowShortcutRouter(
  notifyTerminalCapture: (
    actionId: KeybindingActionId,
    context: KeybindingContext,
    state: ShortcutState
  ) => void
): SecondaryWindowShortcutRouter {
  const canSkipPlainKeystroke = createBareOrShiftOnlyKeybindingMatcher(
    shortcutPlatform,
    WINDOW_SHORTCUT_ACTION_IDS
  )

  const dispatch = (
    event: KeyboardEvent,
    action: WindowShortcutAction,
    input: TextShortcutInput,
    context: KeybindingContext,
    state: ShortcutState
  ): boolean => {
    // Reload stays with the page or browser pane; zoom-ipc-bridge owns keyboard zoom here.
    if (action.type === 'forceReload' || action.type === 'zoom') {
      return false
    }
    const decision = resolveWindowShortcutDispatch(action, {
      input,
      isAutoRepeat: event.repeat,
      floatingTerminalInputFocused:
        context === 'terminal' && isEventTargetInsideFloatingWorkspacePanel(event.target),
      floatingPanelFocused: isFloatingWorkspaceKeyTarget(event.target),
      voice: useAppStore.getState().settings?.voice
    })
    if (decision === 'pass') {
      return false
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    if (decision === 'consume') {
      return true
    }
    // Why here, as in main's router: only a global plugin command replaces what Orca would run, except on a punctuation key.
    const pluginCommand = findPluginCommandForKeybinding(
      state.pluginCommands,
      input,
      shortcutPlatform,
      state.keybindings,
      isPunctuationIndexJump(action, input, shortcutPlatform) &&
        Boolean(useAppStore.getState().activeWorktreeId),
      {
        context,
        terminalShortcutPolicy: normalizeTerminalShortcutPolicy(state.terminalShortcutPolicy),
        terminalFirstShortcutExceptions: state.terminalFirstShortcutExceptions
      },
      state.floatingWorkspaceShortcutsActive
    )
    if (pluginCommand) {
      // A held key runs the command once.
      if (!event.repeat) {
        runPluginCommandFromKeybinding(pluginCommand)
      }
      return true
    }
    const actionId = getWindowShortcutActionId(action)
    if (actionId && windowShortcutActionCapturesTerminal(action)) {
      notifyTerminalCapture(actionId, context, state)
    }
    const preferBrowserAddressBar =
      action.type === 'toggleRightSidebar' &&
      context !== 'terminal' &&
      keybindingMatchesAction('browser.focusAddressBar', input, shortcutPlatform, state.keybindings)
    runWindowShortcutAction(action, preferBrowserAddressBar)
    return true
  }

  return (event, detected, state) => {
    const { keybindings, floatingWorkspaceShortcutsActive } = state
    if (
      event.defaultPrevented ||
      (!detected && canSkipPlainKeystroke(event, keybindings, NO_PLUGIN_COMMANDS)) ||
      textInputOwnsComposition(event) ||
      (event.target instanceof Element &&
        event.target.closest('[data-shortcut-recorder-active]') !== null)
    ) {
      return
    }
    const context = getKeybindingContext(event.target)
    const terminalShortcutPolicy = normalizeTerminalShortcutPolicy(state.terminalShortcutPolicy)
    const terminalFirstShortcutExceptions = state.terminalFirstShortcutExceptions
    if (detected) {
      const doubleTapInput = { type: 'keyDown', doubleTapModifier: detected.modifier }
      const doubleTapAction = resolveWindowShortcutAction(
        doubleTapInput,
        shortcutPlatform,
        keybindings,
        {
          context: 'app',
          terminalShortcutPolicy,
          terminalFirstShortcutExceptions,
          floatingWorkspaceShortcutsActive
        }
      )
      if (doubleTapAction && dispatch(event, doubleTapAction, doubleTapInput, context, state)) {
        return
      }
    }
    const matchOptions = { context, terminalShortcutPolicy, terminalFirstShortcutExceptions }
    // Held switchers commit on modifier keyup, which RecentTabSwitcher owns.
    if (
      matchesRecentTabSwitcherChord(event, shortcutPlatform, keybindings, matchOptions) ||
      markdownEditorOwnsShortcut(event)
    ) {
      return
    }
    const action = resolveWindowShortcutAction(event, shortcutPlatform, keybindings, {
      ...matchOptions,
      floatingWorkspaceShortcutsActive
    })
    if (action) {
      dispatch(event, action, event, context, state)
    }
  }
}

import {
  getWindowShortcutActionId,
  resolveWindowShortcutAction,
  type WindowShortcutAction,
  type WindowShortcutInput
} from '#shared/keybindings/window-shortcut-policy'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { hasModifier } from '#shared/keybindings/parser'
import type { KeybindingActionId, KeybindingOverrides } from '#shared/keybindings/types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import type { BrowserPageZoomDirection } from '#shared/browser/site-settings/browser-page-zoom'
import {
  replayableShortcut,
  type GuestShortcutSequenceUpdate
} from '#shared/browser/guest-lifecycle/browser-page-command-target'
import { claimChordForPlugin } from '../../../../plugins/commands/plugin-chord-claims'
import type { ResolveRenderer } from '../../browser-guest-renderer-target'
import { matchBrowserPageChord, type BrowserPageChord } from './browser-guest-page-chords'
import {
  matchesGuestTabShortcut,
  matchesGuestReboundWorktreeChord,
  matchesGuestRightSidebarPanelShortcut
} from './browser-guest-tab-shortcut'
import {
  shortcutProducesText,
  textInputOwnsComposition
} from '#shared/keybindings/text-input-shortcut-policy'

export type ShouldForwardDictationShortcut = () => boolean
export type IsMobileEmulatorEnabled = () => boolean
export type GuestShortcutInput = WindowShortcutInput & {
  isAutoRepeat?: boolean
  isComposing?: boolean
  altGraph?: boolean
  getModifierState?: (key: string) => boolean
}

export type GuestShortcutForwardContext = {
  browserTabId: string
  resolveRenderer: ResolveRenderer
  isLocalRenderer?: (renderer: Electron.WebContents) => boolean
  shouldForwardDictationShortcut?: ShouldForwardDictationShortcut
  isMobileEmulatorEnabled?: IsMobileEmulatorEnabled
  getKeybindings?: () => KeybindingOverrides | undefined
  /** Read per key; absent = the floating chords stay with the page. */
  getFloatingWorkspaceShortcutsActive?: () => boolean
  resolveWorktreeId?: (browserTabId: string) => string | null
  resolveWorkspaceId?: (browserTabId: string) => string | null
  forwardBrowserPageZoom: (direction: BrowserPageZoomDirection) => void
  /** False for plugin frames: no address bar, history, find or page zoom, so zoom and the
   *  right sidebar chord go to Orca, and Close closes the active tab rather than a browser source. */
  browserPage?: boolean
  /** True for non-browser-page guests that still zoom themselves (e.g., workspace-doc previews). */
  ownsPageZoom?: boolean
}

type GuestKeyPress = {
  ctx: GuestShortcutForwardContext
  input: GuestShortcutInput
  action: WindowShortcutAction | null
  /** Whether the guest is a browser page, with its own address bar, history, find and zoom. */
  page: boolean
  keybindings: KeybindingOverrides | undefined
  pageChord: () => BrowserPageChord | null
}

/** Orca actions that only tell the renderer to act. */
const ACTION_CHANNELS: Partial<Record<KeybindingActionId, string>> = {
  // Why: Orca takes Mod+B over page shortcuts, as it does in terminals and editors.
  'sidebar.left.toggle': 'ui:toggleLeftSidebar',
  'sidebar.right.toggle': 'ui:toggleRightSidebar',
  'worktree.palette': 'ui:toggleWorktreePalette',
  'worktree.quickOpen': 'ui:toggleQuickOpen',
  'tab.openQuickCommandsMenu': 'ui:toggleQuickCommandsMenu',
  'workspace.create': 'ui:openNewWorkspace',
  'workspace.openBoard': 'ui:openWorkspaceBoard',
  'view.tasks': 'ui:openTasks',
  'dashboard.toggle': 'ui:toggleAgentDashboard',
  'app.settings': 'ui:openSettings',
  'voice.dictation': 'ui:dictationKeyDown',
  'floatingTerminal.toggle': 'ui:toggleFloatingTerminal',
  'tab.previousRecent': 'ui:switchRecentTab'
}

function sendGuestAction(
  ctx: GuestShortcutForwardContext,
  renderer: Electron.WebContents,
  actionId: KeybindingActionId
): boolean {
  if (actionId === 'tab.close') {
    // Guest focus may leave active-tab state stale in splits.
    if (ctx.browserPage === false) {
      renderer.send('ui:closeActiveTab')
    } else {
      renderer.send('ui:closeActiveTab', { sourceId: ctx.browserTabId })
    }
    return true
  }
  if (actionId === 'app.forceReload') {
    renderer.reloadIgnoringCache()
    return true
  }
  if (actionId === 'zoom.in' || actionId === 'zoom.out' || actionId === 'zoom.reset') {
    const direction = actionId === 'zoom.in' ? 'in' : actionId === 'zoom.out' ? 'out' : 'reset'
    if (ctx.browserPage === false && !ctx.ownsPageZoom) {
      renderer.send('terminal:zoom', direction)
    } else {
      ctx.forwardBrowserPageZoom(direction)
    }
    return true
  }
  if (actionId === 'worktree.history.back' || actionId === 'worktree.history.forward') {
    renderer.send(
      'ui:worktreeHistoryNavigate',
      actionId === 'worktree.history.back' ? 'back' : 'forward'
    )
    return true
  }
  const channel = ACTION_CHANNELS[actionId]
  if (!channel) {
    return false
  }
  renderer.send(channel)
  return true
}

/** Dispatch by ID so the final chord cannot trigger an unrelated shortcut. */
export function forwardGuestSequenceAction(
  ctx: GuestShortcutForwardContext,
  renderer: Electron.WebContents,
  actionId: KeybindingActionId
): void {
  if (sendGuestAction(ctx, renderer, actionId)) {
    return
  }
  renderer.send('ui:guestShortcutSequence', {
    type: 'run',
    actionId,
    floatingWorkspaceFocused:
      ctx.resolveWorktreeId?.(ctx.browserTabId) === FLOATING_TERMINAL_WORKTREE_ID
  } satisfies GuestShortcutSequenceUpdate)
}

/** Ctrl+Alt can be AltGr on Windows/Linux; leave those chords with the page. */
function mayBeAltGraph(input: GuestShortcutInput): boolean {
  return process.platform !== 'darwin' && hasModifier(input, 'control') && hasModifier(input, 'alt')
}

/** Non-primary guest chords stay on the page; primary app chords retain guest precedence. */
function usesPrimaryModifier(input: GuestShortcutInput): boolean {
  return process.platform === 'darwin'
    ? hasModifier(input, 'meta') || input.doubleTapModifier === 'Cmd'
    : hasModifier(input, 'control') || input.doubleTapModifier === 'Ctrl'
}

/** A page's right sidebar chord replays for plugin bindings, after the page and its grab shortcut get priority. */
function replaysRightSidebar({ input, action, page, keybindings, pageChord }: GuestKeyPress) {
  return (
    page &&
    action?.type === 'toggleRightSidebar' &&
    pageChord() === null &&
    !textInputOwnsComposition(input) &&
    !shortcutProducesText(input, process.platform) &&
    !keybindingMatchesAction('browser.grabElement', input, process.platform, keybindings)
  )
}

/** An IME composition keeps the key, as in the main window. */
function forwardsDictation({ ctx, input, action }: GuestKeyPress): boolean {
  return (
    action?.type === 'dictationKeyDown' &&
    !textInputOwnsComposition(input) &&
    ctx.shouldForwardDictationShortcut?.() === true
  )
}

/** Only a local renderer can show the plugins view. */
function opensPluginsView({ ctx, input, keybindings }: GuestKeyPress): boolean {
  if (
    mayBeAltGraph(input) ||
    !usesPrimaryModifier(input) ||
    textInputOwnsComposition(input) ||
    !keybindingMatchesAction('view.plugins', input, process.platform, keybindings, {
      context: 'app'
    })
  ) {
    return false
  }
  const renderer = ctx.resolveRenderer(ctx.browserTabId)
  return renderer !== null && ctx.isLocalRenderer?.(renderer) === true
}

/** The page keeps its own zoom, address bar and browser chords, and dictation nothing would receive. */
function pageKeepsAction(
  { ctx, page, pageChord }: GuestKeyPress,
  action: WindowShortcutAction,
  dictates: boolean
): boolean {
  return (
    (action.type === 'dictationKeyDown' && !dictates) ||
    (action.type === 'zoom' && (page || ctx.ownsPageZoom === true)) ||
    (action.type === 'toggleRightSidebar' && page) ||
    pageChord() !== null
  )
}

/** Sends the action the guest's key stands for; false when none does. */
function sendSingleChordAction(
  { input, action, page, keybindings, ctx }: GuestKeyPress,
  renderer: Electron.WebContents,
  isFloatingGuest: boolean,
  dictates: boolean
): boolean {
  if (keybindingMatchesAction('tab.close', input, process.platform, keybindings)) {
    return sendGuestAction(ctx, renderer, 'tab.close')
  }
  if (
    keybindingMatchesAction('sidebar.projects.toggleCollapse', input, process.platform, keybindings)
  ) {
    renderer.send('ui:toggleProjectsCollapse')
    return true
  }
  if (action?.type === 'jumpToWorktreeIndex' || action?.type === 'jumpToTabIndex') {
    if (isFloatingGuest) {
      renderer.send('ui:selectFloatingIndex', { index: action.index })
    } else {
      renderer.send(
        action.type === 'jumpToTabIndex' ? 'ui:jumpToTabIndex' : 'ui:jumpToWorktreeIndex',
        action.index
      )
    }
    return true
  }
  const actionId = action && getWindowShortcutActionId(action)
  if (
    !actionId ||
    (actionId === 'sidebar.right.toggle' && page) ||
    (actionId === 'voice.dictation' && !dictates)
  ) {
    return false
  }
  return sendGuestAction(ctx, renderer, actionId)
}

export function forwardGuestShortcutInput(
  ctx: GuestShortcutForwardContext,
  event: Electron.Event,
  input: GuestShortcutInput,
  action = resolveWindowShortcutAction(input, process.platform, ctx.getKeybindings?.(), {
    floatingWorkspaceShortcutsActive: ctx.getFloatingWorkspaceShortcutsActive?.() === true
  })
): boolean {
  const { browserTabId, resolveRenderer } = ctx
  const page = ctx.browserPage !== false
  const keybindings = ctx.getKeybindings?.()
  const workspaceId = () => ctx.resolveWorkspaceId?.(browserTabId) || undefined
  // Why lazy: held keys with no Orca action never pay for the page-chord match.
  let matchedChord: BrowserPageChord | null | undefined
  const pageChord = () => {
    if (matchedChord === undefined) {
      matchedChord = page
        ? matchBrowserPageChord(input, keybindings, () => workspaceId() !== undefined)
        : null
    }
    return matchedChord
  }
  const press: GuestKeyPress = { ctx, input, action, page, keybindings, pageChord }
  /** Suppresses the guest's own handling even if no renderer can be resolved. */
  const claimAndSend = (actionId: KeybindingActionId | null): true => {
    event.preventDefault()
    const renderer = resolveRenderer(browserTabId)
    if (renderer && actionId) {
      sendGuestAction(ctx, renderer, actionId)
    }
    return true
  }

  const replaysSidebar = replaysRightSidebar(press)
  const dictates = forwardsDictation(press)
  const opensPlugins = opensPluginsView(press)
  // Why: replay into the renderer's own shortcut owners so a page answers these chords exactly as the rest of Orca does.
  const replaysInRenderer = () =>
    replaysSidebar ||
    opensPlugins ||
    (!page &&
      !mayBeAltGraph(input) &&
      matchesGuestRightSidebarPanelShortcut(input, process.platform, keybindings)) ||
    matchesGuestTabShortcut(
      input,
      process.platform,
      keybindings,
      ctx.isMobileEmulatorEnabled?.() ?? true
    ) ||
    matchesGuestReboundWorktreeChord(input, process.platform, keybindings)

  // Why: a key Orca takes from the page as its own action runs a plugin bound to it instead, as in Orca's own UI.
  if (
    action !== null &&
    !pageKeepsAction(press, action, dictates) &&
    !mayBeAltGraph(input) &&
    claimChordForPlugin({
      action,
      input,
      keybindings,
      matchOptions: { context: 'app' },
      isAutoRepeat: Boolean(input.isAutoRepeat),
      target: resolveRenderer(browserTabId)
    })
  ) {
    event.preventDefault()
    return true
  }
  if (action?.type === 'zoom') {
    return claimAndSend(getWindowShortcutActionId(action))
  }
  if (input.isAutoRepeat) {
    // Why: Orca claims a held chord on every repeat but acts once, so repeats never reach the page.
    const claimsRepeat = dictates || action?.type === 'toggleLeftSidebar' || replaysInRenderer()
    if (claimsRepeat) {
      event.preventDefault()
    }
    return claimsRepeat
  }
  if (action?.type === 'worktreeHistoryNavigate' || action?.type === 'toggleFloatingTerminal') {
    return claimAndSend(getWindowShortcutActionId(action))
  }
  if (keybindingMatchesAction('tab.previousRecent', input, process.platform, keybindings)) {
    return claimAndSend('tab.previousRecent')
  }

  const renderer = resolveRenderer(browserTabId)
  if (!renderer) {
    return false
  }
  // Route floating guests to their own workspace for tab-number shortcuts.
  const isFloatingGuest = ctx.resolveWorktreeId?.(browserTabId) === FLOATING_TERMINAL_WORKTREE_ID
  const chord = pageChord()
  if (chord) {
    chord.send(renderer, browserTabId, workspaceId)
  } else if (!sendSingleChordAction(press, renderer, isFloatingGuest, dictates)) {
    if (action?.type === 'dictationKeyDown' || !replaysInRenderer()) {
      return false
    }
    renderer.send('ui:browserPageTabShortcut', replayableShortcut(input))
  }
  // Prevent the guest from also handling the forwarded chord.
  event.preventDefault()
  return true
}

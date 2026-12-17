import {
  resolveWindowShortcutAction,
  type WindowShortcutInput
} from '../../../../../shared/keybindings/window-shortcut-policy'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import { hasModifier } from '../../../../../shared/keybindings/parser'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { BrowserPageZoomDirection } from '../../../../../shared/browser/site-settings/browser-page-zoom'
import type { BrowserFindTarget } from '../../../../../shared/browser/guest-lifecycle/browser-find-source'
import type {
  BrowserPageTabShortcut,
  BrowserSplitFocusEligibility
} from '../../../../../shared/browser/guest-lifecycle/browser-page-command-target'
import type { ResolveRenderer } from '../../browser-guest-renderer-target'
import {
  matchesGuestTabShortcut,
  matchesGuestReboundWorktreeChord
} from './browser-guest-tab-shortcut'
import { textInputOwnsComposition } from '../../../../../shared/keybindings/text-input-shortcut-policy'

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
  /** Read per key; absent or false leaves split-focus chords with the page. */
  getSplitFocusEligibility?: (browserTabId: string) => BrowserSplitFocusEligibility | null
  /** Page split focus moves from when the guest is not that page (document previews). */
  splitFocusSourcePageId?: () => string | null
  forwardBrowserPageZoom: (event: Electron.Event, direction: BrowserPageZoomDirection) => void
  /** False for plugin frames: no address bar, history, find or page zoom, so zoom and the
   *  right sidebar chord go to Orca, and Close closes the active tab rather than a browser source. */
  browserPage?: boolean
  /** True for non-browser-page guests that still zoom themselves (e.g., workspace-doc previews). */
  ownsPageZoom?: boolean
}

export function forwardGuestShortcutInput(
  ctx: GuestShortcutForwardContext,
  event: Electron.Event,
  input: GuestShortcutInput,
  action = resolveWindowShortcutAction(input, process.platform, ctx.getKeybindings?.(), {
    floatingWorkspaceShortcutsActive: ctx.getFloatingWorkspaceShortcutsActive?.() === true
  })
): boolean {
  const {
    browserTabId,
    resolveRenderer,
    isLocalRenderer,
    shouldForwardDictationShortcut,
    isMobileEmulatorEnabled,
    getKeybindings,
    resolveWorktreeId,
    resolveWorkspaceId,
    getSplitFocusEligibility,
    forwardBrowserPageZoom
  } = ctx
  const page = ctx.browserPage !== false
  const keybindings = getKeybindings?.()
  // An IME composition keeps the key, as in the main window.
  const forwardsDictation =
    action?.type === 'dictationKeyDown' &&
    !textInputOwnsComposition(input) &&
    shouldForwardDictationShortcut?.() === true
  // Why: Ctrl+Alt can be AltGr on Windows/Linux; leave those chords with the page.
  const mayBeAltGraph =
    process.platform !== 'darwin' && hasModifier(input, 'control') && hasModifier(input, 'alt')
  // Why: non-primary guest chords stay on the page; primary app chords retain guest precedence.
  const primaryModifier = process.platform === 'darwin' ? 'meta' : 'control'
  const primaryDoubleTap = process.platform === 'darwin' ? 'Cmd' : 'Ctrl'
  const matchesPlugins =
    !mayBeAltGraph &&
    (hasModifier(input, primaryModifier) || input.doubleTapModifier === primaryDoubleTap) &&
    !textInputOwnsComposition(input) &&
    keybindingMatchesAction('view.plugins', input, process.platform, keybindings, {
      context: 'app'
    }) &&
    (() => {
      const renderer = resolveRenderer(browserTabId)
      return renderer !== null && isLocalRenderer?.(renderer) === true
    })()
  if (action?.type === 'zoom') {
    if (!page && !ctx.ownsPageZoom) {
      // Why: a plugin frame has no page zoom; Orca zooms what it would with focus outside a pane.
      event.preventDefault()
      resolveRenderer(browserTabId)?.send('terminal:zoom', action.direction)
      return true
    }
    forwardBrowserPageZoom(event, action.direction)
    return true
  }
  const splitFocusDirection = keybindingMatchesAction(
    'tab.focusLeftSplit',
    input,
    process.platform,
    keybindings
  )
    ? 'left'
    : keybindingMatchesAction('tab.focusRightSplit', input, process.platform, keybindings)
      ? 'right'
      : null
  const splitFocusEligibility = splitFocusDirection
    ? (getSplitFocusEligibility?.(browserTabId) ?? null)
    : null
  const claimsSplitFocus = splitFocusEligibility?.hasHorizontalSplit === true
  if (input.isAutoRepeat) {
    if (
      forwardsDictation ||
      matchesPlugins ||
      action?.type === 'toggleLeftSidebar' ||
      claimsSplitFocus ||
      // Why: Orca claims a held tab or worktree chord on every repeat but acts once, so repeats never reach the page.
      matchesGuestTabShortcut(
        input,
        process.platform,
        keybindings,
        isMobileEmulatorEnabled?.() ?? true
      ) ||
      matchesGuestReboundWorktreeChord(input, process.platform, keybindings)
    ) {
      event.preventDefault()
      return true
    }
    return false
  }
  if (action?.type === 'worktreeHistoryNavigate') {
    // Suppress guest history handling even if no renderer can be resolved.
    event.preventDefault()
    const renderer = resolveRenderer(browserTabId)
    renderer?.send('ui:worktreeHistoryNavigate', action.direction)
    return true
  }

  if (action?.type === 'toggleFloatingTerminal') {
    event.preventDefault()
    const renderer = resolveRenderer(browserTabId)
    renderer?.send('ui:toggleFloatingTerminal')
    return true
  }

  if (keybindingMatchesAction('tab.previousRecent', input, process.platform, keybindings)) {
    event.preventDefault()
    const renderer = resolveRenderer(browserTabId)
    renderer?.send('ui:switchRecentTab')
    return true
  }

  const renderer = resolveRenderer(browserTabId)
  if (!renderer) {
    return false
  }
  // Route floating guests to their own workspace for tab-number shortcuts.
  const isFloatingGuest = resolveWorktreeId?.(browserTabId) === FLOATING_TERMINAL_WORKTREE_ID
  if (
    page &&
    keybindingMatchesAction('browser.focusAddressBar', input, process.platform, keybindings)
  ) {
    // Transfer WebContents focus off the guest before the renderer focuses the address bar input.
    if (typeof renderer.focus === 'function') {
      renderer.focus()
    }
    renderer.send('ui:focusBrowserAddressBar', { browserPageId: browserTabId })
  } else if (
    page &&
    keybindingMatchesAction('browser.showHistory', input, process.platform, keybindings)
  ) {
    renderer.send('ui:showBrowserHistory', { browserPageId: browserTabId })
  } else if (
    page &&
    keybindingMatchesAction('browser.hardReload', input, process.platform, keybindings)
  ) {
    // The renderer owns the parked webview used for reload.
    renderer.send('ui:hardReloadBrowserPage', { browserPageId: browserTabId })
  } else if (
    page &&
    keybindingMatchesAction('browser.reload', input, process.platform, keybindings)
  ) {
    // Renderer reload also handles parked-webview eviction.
    renderer.send('ui:reloadBrowserPage', { browserPageId: browserTabId })
  } else if (
    page &&
    keybindingMatchesAction('browser.find', input, process.platform, keybindings)
  ) {
    // Target the owning split; client-hosted guests can receive Find without a workspace ID.
    const browserWorkspaceId = resolveWorkspaceId?.(browserTabId) || undefined
    const target: BrowserFindTarget = { browserPageId: browserTabId, browserWorkspaceId }
    renderer.send('ui:findInBrowserPage', target)
  } else if (
    // Client-hosted panes have no workspace or annotation listener; leave the chord to the page.
    page &&
    resolveWorkspaceId?.(browserTabId) &&
    keybindingMatchesAction('browser.annotateElement', input, process.platform, keybindings)
  ) {
    renderer.send('browser:grabModeToggle', browserTabId, 'annotate')
  } else if (
    page &&
    keybindingMatchesAction('browser.back', input, process.platform, keybindings)
  ) {
    // macOS side-button remaps can arrive as history keys instead of mouse events.
    renderer.send('ui:browserHistoryNavigate', { browserPageId: browserTabId, direction: 'back' })
  } else if (
    page &&
    keybindingMatchesAction('browser.forward', input, process.platform, keybindings)
  ) {
    renderer.send('ui:browserHistoryNavigate', {
      browserPageId: browserTabId,
      direction: 'forward'
    })
  } else if (keybindingMatchesAction('tab.close', input, process.platform, keybindings)) {
    if (page) {
      // Guest focus may leave active-tab state stale in splits; close by source ID.
      renderer.send('ui:closeActiveTab', { sourceId: browserTabId })
    } else {
      renderer.send('ui:closeActiveTab')
    }
  } else if (
    keybindingMatchesAction('sidebar.projects.toggleCollapse', input, process.platform, keybindings)
  ) {
    renderer.send('ui:toggleProjectsCollapse')
  } else if (action?.type === 'toggleLeftSidebar') {
    // Why: Orca takes Mod+B over page shortcuts, as it does in terminals and editors.
    renderer.send('ui:toggleLeftSidebar')
  } else if (!page && action?.type === 'toggleRightSidebar') {
    // Why: a browser page keeps Mod+L for its address bar.
    renderer.send('ui:toggleRightSidebar')
  } else if (action?.type === 'toggleWorktreePalette') {
    renderer.send('ui:toggleWorktreePalette')
  } else if (action?.type === 'toggleQuickOpen') {
    renderer.send('ui:toggleQuickOpen')
  } else if (action?.type === 'toggleQuickCommandsMenu') {
    renderer.send('ui:toggleQuickCommandsMenu')
  } else if (action?.type === 'openNewWorkspace') {
    renderer.send('ui:openNewWorkspace')
  } else if (action?.type === 'openWorkspaceBoard') {
    renderer.send('ui:openWorkspaceBoard')
  } else if (action?.type === 'openTasks') {
    renderer.send('ui:openTasks')
  } else if (action?.type === 'toggleAgentDashboard') {
    renderer.send('ui:toggleAgentDashboard')
  } else if (action?.type === 'openSettings') {
    renderer.send('ui:openSettings')
  } else if (action?.type === 'forceReload') {
    renderer.reloadIgnoringCache()
  } else if (action?.type === 'jumpToWorktreeIndex') {
    if (isFloatingGuest) {
      renderer.send('ui:selectFloatingIndex', { index: action.index })
    } else {
      renderer.send('ui:jumpToWorktreeIndex', action.index)
    }
  } else if (action?.type === 'jumpToTabIndex') {
    if (isFloatingGuest) {
      renderer.send('ui:selectFloatingIndex', { index: action.index })
    } else {
      renderer.send('ui:jumpToTabIndex', action.index)
    }
  } else if (action?.type === 'dictationKeyDown') {
    if (!forwardsDictation) {
      return false
    }
    renderer.send('ui:dictationKeyDown')
  } else if (claimsSplitFocus && splitFocusDirection !== null) {
    const canFocusInDirection =
      splitFocusDirection === 'left'
        ? splitFocusEligibility.canFocusLeft
        : splitFocusEligibility.canFocusRight
    // Claim the chord at the outer horizontal edge without transferring WebContents focus off the guest.
    if (canFocusInDirection) {
      // Transfer WebContents focus off the guest so the target split's host surface can receive typing.
      if (typeof renderer.focus === 'function') {
        renderer.focus()
      }
      const { key, code, alt, meta, control, shift, doubleTapModifier } = input
      const sourceBrowserPageId = ctx.splitFocusSourcePageId?.() ?? (page ? browserTabId : null)
      const shortcut: BrowserPageTabShortcut = {
        key,
        code,
        alt,
        meta,
        control,
        shift,
        doubleTapModifier,
        ...(sourceBrowserPageId ? { sourceBrowserPageId } : {})
      }
      renderer.send('ui:browserPageTabShortcut', shortcut)
    }
  } else if (
    matchesPlugins ||
    matchesGuestTabShortcut(
      input,
      process.platform,
      keybindings,
      isMobileEmulatorEnabled?.() ?? true
    ) ||
    matchesGuestReboundWorktreeChord(input, process.platform, keybindings)
  ) {
    // Why: replay into the renderer's own shortcut owners so a page answers these chords exactly as the rest of Orca does.
    const { key, code, alt, meta, control, shift, doubleTapModifier } = input
    const shortcut: BrowserPageTabShortcut = {
      key,
      code,
      alt,
      meta,
      control,
      shift,
      doubleTapModifier,
      ...(page ? { sourceBrowserPageId: browserTabId } : {})
    }
    renderer.send('ui:browserPageTabShortcut', shortcut)
  } else {
    return false
  }
  // Prevent the guest from also handling the forwarded chord.
  event.preventDefault()
  return true
}

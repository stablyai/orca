import { BrowserWindow, type WebContents } from 'electron'
import type { UIZoomDirection } from '../../shared/app-lifecycle/windows/ui-zoom-level'
import type { WorkspaceIdentity } from '../../shared/window-ownership/window-claims'
import { isHiddenHelperContents } from '../browser/hidden-helper-window'
import {
  setAllWindowBroadcaster,
  setFullWindowBroadcaster,
  setFullWindowLiveChecker,
  setFullWindowVisibilityChecker,
  setShownVisibleWindowChecker,
  type BroadcastableWindow
} from '../host/full-window-broadcast-port'
import { isWindowlessLaunch } from './activation/foreground-activation-policy'
import { hasMainWindowBeenShown, isMainWindowVisible } from './visibility/main-window-visibility'
import {
  hasNonMainWorkspaceOwners,
  ownerOfWorkspace,
  ownerOfWorkspaceTab
} from '../runtime/window-ownership/window-ownership-reader'
import {
  fullAndActivityWindows,
  appWindowByKey,
  focusedFullWindow,
  focusedWindow,
  hasLiveFullWindowOrFallback as hasLiveRegisteredFullWindowOrFallback,
  mainWindowWebContents,
  windowOfSender,
  type AppWindowEntry
} from './app-window-registry'
import { zoomCompanionWindow } from './companion-window-zoom'

function safeSend(
  contents: Pick<WebContents, 'isDestroyed' | 'send'> | null | undefined,
  channel: string,
  args: unknown[]
): boolean {
  if (!contents || (typeof contents.isDestroyed === 'function' && contents.isDestroyed())) {
    return false
  }
  try {
    contents.send(channel, ...args)
    return true
  } catch {
    return false
  }
}

/** Sender-scoped: resolve the BrowserWindow owning an IPC sender. */
export function resolveSenderWindow(sender: WebContents): BrowserWindow | null {
  if (sender.isDestroyed()) {
    return null
  }
  const registered = windowOfSender(sender)
  if (registered) {
    return registered.window
  }
  const window = BrowserWindow.fromWebContents(sender)
  return window && !window.isDestroyed() ? window : null
}

/** Sender-scoped: send directly back to the requesting WebContents. */
export function sendToSenderWindow(
  sender: Pick<WebContents, 'isDestroyed' | 'send'>,
  channel: string,
  ...args: unknown[]
): boolean {
  return safeSend(sender, channel, args)
}

/** Main-only: send to the main window (returns false when no main window is live). */
export function sendToMainWindow(channel: string, ...args: unknown[]): boolean {
  return safeSend(mainWindowWebContents(), channel, args)
}

/** Workspace-owner: resolve the window key that currently owns a workspace (throws if unwired). */
export function ownerOf(ws: WorkspaceIdentity): string {
  return ownerOfWorkspace(ws)
}

/** O(1) check whether any workspace is currently owned by a non-main window. */
export function hasNonMainWorkspaceOwner(): boolean {
  return hasNonMainWorkspaceOwners()
}

/** Workspace-owner: resolve the live window entry that owns a workspace, or null if closed. */
export function ownerWindow(ws: WorkspaceIdentity): AppWindowEntry | null {
  return appWindowByKey(ownerOf(ws))
}

/** Tab-owner: the window drawing a tab, which in a split workspace may be a tab window. */
export function ownerOfTab(ws: WorkspaceIdentity, tabId: string | null | undefined): string {
  return ownerOfWorkspaceTab(ws, tabId)
}

/** Focused-window: send to the focused full window, falling back to last-focused full or main. */
export function sendToFocusedFullWindow(channel: string, ...args: unknown[]): boolean {
  return safeSend(focusedFullWindow()?.window.webContents, channel, args)
}

/** Focused-window: zoom a focused companion directly, else let the focused renderer zoom itself. */
export function routeMenuZoomToFocusedWindow(direction: UIZoomDirection): boolean {
  const focused = focusedWindow()
  if (focused?.trust === 'companion') {
    zoomCompanionWindow(focused.window, direction)
    return true
  }
  if (focused?.trust === 'activity') {
    return safeSend(focused.window.webContents, 'terminal:zoom', [direction])
  }
  return sendToFocusedFullWindow('terminal:zoom', direction)
}

/** All-window: broadcast to every live full app window and the Activity window. */
export function sendToAllFullWindows(channel: string, ...args: unknown[]): number {
  let sent = 0
  for (const entry of fullAndActivityWindows()) {
    if (safeSend(entry.window.webContents, channel, args)) {
      sent += 1
    }
  }
  return sent
}

/** All-window: broadcast to every live full app window and the Activity window, except the sender. */
export function sendToOtherFullWindows(
  excludedWebContentsId: number | undefined,
  channel: string,
  ...args: unknown[]
): number {
  let sent = 0
  for (const entry of fullAndActivityWindows()) {
    if (entry.webContentsId === excludedWebContentsId) {
      continue
    }
    if (safeSend(entry.window.webContents, channel, args)) {
      sent += 1
    }
  }
  return sent
}

/** Broadcast to every live full window, also covering an unregistered window passed directly in tests. */
export function sendToAllFullWindowsOrFallback(
  fallbackWindow: BroadcastableWindow | null | undefined,
  channel: string,
  ...args: unknown[]
): number {
  let sent = 0
  const sentIds = new Set<number>()
  for (const entry of fullAndActivityWindows()) {
    if (safeSend(entry.window.webContents, channel, args)) {
      sent += 1
      sentIds.add(entry.webContentsId)
    }
  }
  if (
    fallbackWindow &&
    !fallbackWindow.isDestroyed() &&
    (fallbackWindow.webContents.id === undefined || !sentIds.has(fallbackWindow.webContents.id)) &&
    safeSend(fallbackWindow.webContents, channel, args)
  ) {
    sent += 1
  }
  return sent
}

setFullWindowBroadcaster(sendToAllFullWindowsOrFallback)
setFullWindowLiveChecker(hasLiveRegisteredFullWindowOrFallback)
setFullWindowVisibilityChecker(() => {
  try {
    const windows = BrowserWindow.getAllWindows()
    // A windowless launch never shows, so it has no show signal to wait for.
    return windows.length === 0 || windows.some(isMainWindowVisible) || isWindowlessLaunch()
  } catch {
    return true
  }
})
setAllWindowBroadcaster((channel, ...args) => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(channel, ...args)
    } catch {
      // A renderer can disappear between isDestroyed() and send().
    }
  }
})
// Only a window the user can see: a hidden helper, or an app window never shown (a background
// launch), is not one, even where Windows reports it visible.
setShownVisibleWindowChecker(
  () =>
    hasMainWindowBeenShown() &&
    BrowserWindow.getAllWindows().some(
      (window) =>
        !window.isDestroyed() &&
        !isHiddenHelperContents(window.webContents) &&
        window.isVisible() &&
        !window.isMinimized()
    )
)

import { app } from 'electron'
import { safelyRevealWindow } from '../../window/activation/focus-existing-window'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { chatPaneKeySessionId } from '../../../shared/agent-session/view/chat-pane-address'
import { getTrustedUIRendererWindow } from '../ui'

export type NotificationClickRoute = {
  worktreeId: string
  repoId: string | null
  paneKey: string | undefined
  paneTarget: ReturnType<typeof parsePaneKey>
  /** Structured chat keys have synthetic leaves; reveal their unified tab instead of a nonexistent PTY pane. */
  isChat: boolean
}

/** Where a notification click lands; null when it has nowhere to go. */
export function resolveNotificationClickRoute(
  worktreeId: string | undefined,
  paneKey: string | undefined,
  isChat: boolean
): NotificationClickRoute | null {
  if (!worktreeId) {
    return null
  }
  const paneTarget = paneKey ? parsePaneKey(paneKey) : null
  // Repo-less folder/floating workspaces still bind clicks through their pane target.
  const repoId = worktreeId.includes('::') ? getRepoIdFromWorktreeId(worktreeId) : null
  if (repoId === null && !paneTarget) {
    return null
  }
  return { worktreeId, repoId, paneKey, paneTarget, isChat }
}

/** Only chat targets: an item's `bot-item:` key also parses as a pane key but names no tab. */
export function resolveChatNoticeClickRoute(
  worktreeId: string | undefined,
  paneKey: string | undefined
): NotificationClickRoute | null {
  return paneKey && chatPaneKeySessionId(paneKey)
    ? resolveNotificationClickRoute(worktreeId, paneKey, true)
    : null
}

export function openNotificationClickRoute(route: NotificationClickRoute): void {
  const { worktreeId, repoId, paneKey, paneTarget, isChat } = route
  const win = getTrustedUIRendererWindow()
  if (!win || win.isDestroyed()) {
    return
  }
  const background = isBackgroundLaunch()
  if (process.platform === 'darwin' && !background) {
    app.focus({ steal: true })
  }
  safelyRevealWindow(win)
  // On Linux (Wayland/X11) and Windows, request app activation after the window is visible, then refocus and raise it.
  if (process.platform !== 'darwin' && !background) {
    try {
      app.focus()
    } catch {
      // Best-effort; BrowserWindow focus below may still work.
    }
    if (!win.isDestroyed()) {
      win.focus()
      try {
        win.moveTop?.()
      } catch {
        // Best-effort z-order raise on X11/Windows.
      }
    }
  }
  if (repoId !== null) {
    win.webContents.send('ui:activateWorktree', { repoId, worktreeId })
  }
  if (!paneTarget) {
    return
  }
  if (isChat) {
    win.webContents.send('ui:focusEditorTab', {
      tabId: paneTarget.tabId,
      worktreeId,
      paneKey,
      userInitiated: true
    })
    return
  }
  // Stable leaf IDs select the exact split pane.
  win.webContents.send('ui:focusTerminal', {
    tabId: paneTarget.tabId,
    worktreeId,
    leafId: paneTarget.leafId,
    ackPaneKeyOnSuccess: paneKey,
    flashFocusedPane: true,
    scrollToBottomIfOutputSinceLastView: true
  })
}

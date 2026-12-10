import { app, Notification } from 'electron'
import {
  getEffectiveNotificationSoundId,
  type NotificationDispatchRequest,
  type NotificationDispatchResult,
  type NotificationSettings
} from '../../../shared/notifications/notification-settings-types'
import { safelyRevealWindow } from '../../window/activation/focus-existing-window'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import {
  scopeSharedFolderWorkspaceKey,
  shareIdOfSharedHostId
} from '../../../shared/workspace/identity/shared-folder-workspace-id'
import type { buildNotificationOptions } from './notification-options'
import { macosNotificationIdentity } from './macos-notification-center'
import {
  activeNotificationsById,
  logNativeNotificationFailure,
  retainNotificationUntilRelease,
  trackNotificationDisplay
} from './native-notification-lifecycle'
import { recordNotificationDeliveryOutcome } from './notification-permission-probe'
import { getTrustedUIRendererWindow } from '../ui'
import {
  cancelPendingDesktopNotification,
  closeDesktopNotification,
  showDesktopNotification
} from '../../notifications/desktop-notification'

function extractChatTabId(paneKey?: string): string | null {
  if (!paneKey) {
    return null
  }
  const last = paneKey.lastIndexOf(':')
  return last > 0 ? paneKey.slice(0, last) : paneKey
}

export function deliverNativeNotification(
  args: NotificationDispatchRequest,
  notificationOptions: ReturnType<typeof buildNotificationOptions>,
  settings: NotificationSettings
): NotificationDispatchResult | Promise<NotificationDispatchResult> {
  if (getEffectiveNotificationSoundId(settings) !== 'system') {
    notificationOptions.silent = true
  }
  const notification = new Notification({
    ...notificationOptions,
    ...macosNotificationIdentity(args)
  })
  if (args.notificationId) {
    const previous = activeNotificationsById.get(args.notificationId)
    if (previous) {
      closeDesktopNotification(previous.notification)
      previous.release()
    }
  }

  // Retain the notification and click handler through display lifetime.
  let clickHandler: (() => void) | null = null
  let failedHandler: ((_event: unknown, error?: string) => void) | null = null
  const displayConfirmation = args.requireDisplayConfirmation
    ? trackNotificationDisplay(notification)
    : undefined
  const entryForId: { notification: Notification; release: () => void } | null = args.notificationId
    ? { notification, release: () => {} }
    : null
  const release = retainNotificationUntilRelease(notification, () => {
    cancelPendingDesktopNotification(notification)
    displayConfirmation?.cancel()
    if (clickHandler) {
      notification.removeListener('click', clickHandler)
      clickHandler = null
    }
    if (failedHandler) {
      notification.removeListener('failed', failedHandler)
      failedHandler = null
    }
    if (args.notificationId && activeNotificationsById.get(args.notificationId) === entryForId) {
      activeNotificationsById.delete(args.notificationId)
    }
  })
  if (entryForId && args.notificationId) {
    entryForId.release = release
    activeNotificationsById.set(args.notificationId, entryForId)
  }

  failedHandler = (_event, error) => {
    // Release immediately on macOS delivery/signing failure instead of waiting for retention expiry.
    logNativeNotificationFailure(args.source, error)
    // Feed permission-card fallback evidence.
    recordNotificationDeliveryOutcome('failed')
    release()
  }
  notification.on('failed', failedHandler)

  const sharedNotificationShareId = shareIdOfSharedHostId(
    args.workspaceExecutionHostId ?? args.executionHost
  )
  // Main-raised notifications for a shared agent may carry raw folder:<id>; route clicks to the share row.
  const worktreeId =
    args.worktreeId && sharedNotificationShareId
      ? scopeSharedFolderWorkspaceKey(sharedNotificationShareId, args.worktreeId)
      : args.worktreeId
  const paneTarget = args.paneKey ? parsePaneKey(args.paneKey) : null
  // Structured chat keys have synthetic leaves; reveal their unified tab instead of a nonexistent PTY pane.
  const chatTarget =
    args.surface === 'agent-session'
      ? paneTarget ?? (extractChatTabId(args.paneKey) ? { tabId: extractChatTabId(args.paneKey)! } : null)
      : null
  // Repo-less folder/floating workspaces still bind clicks through their pane target.
  const repoId = worktreeId?.includes('::') ? getRepoIdFromWorktreeId(worktreeId) : null
  if (worktreeId) {
    clickHandler = () => {
      release()
      const win = getTrustedUIRendererWindow()
      if (!win || win.isDestroyed()) {
        return
      }
      if (process.platform === 'darwin' && !isBackgroundLaunch()) {
        app.focus({ steal: true })
      }
      safelyRevealWindow(win)
      if (process.platform === 'win32' && !isBackgroundLaunch()) {
        try {
          win.moveTop()
          win.setAlwaysOnTop(true)
          setTimeout(() => {
            if (!win.isDestroyed()) {
              win.setAlwaysOnTop(false)
            }
          }, 250)
        } catch {
          // Best-effort foreground activation on Windows
        }
      }
      const targetRepoId = repoId ?? worktreeId
      win.webContents.send('ui:activateWorktree', {
        repoId: targetRepoId,
        worktreeId,
        ...(chatTarget ? { providesInitialSurface: true } : {})
      })
      if (chatTarget) {
        win.webContents.send('ui:focusEditorTab', {
          tabId: chatTarget.tabId,
          worktreeId,
          paneKey: args.paneKey,
          userInitiated: true
        })
        return
      }
      if (!paneTarget) {
        return
      }
      // Stable leaf IDs select the exact split pane.
      win.webContents.send('ui:focusTerminal', {
        tabId: paneTarget.tabId,
        worktreeId,
        leafId: paneTarget.leafId,
        ackPaneKeyOnSuccess: args.paneKey,
        flashFocusedPane: true,
        scrollToBottomIfOutputSinceLastView: true
      })
    }
    notification.on('click', clickHandler)
  }

  const submitted = showDesktopNotification(notification, displayConfirmation?.start)

  if (displayConfirmation) {
    return displayConfirmation.result.then((displayed) => {
      if (!displayed) {
        release()
        return { delivered: false, reason: 'not-displayed' }
      }
      recordNotificationDeliveryOutcome('delivered')
      return { delivered: true }
    })
  }

  if (submitted instanceof Promise) {
    // Why: a stalled Linux service never receives the banner, so it is not announced.
    return submitted.then((shown) =>
      shown ? { delivered: true } : { delivered: false, reason: 'not-displayed' }
    )
  }
  return { delivered: true }
}

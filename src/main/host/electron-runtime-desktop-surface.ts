import { BrowserWindow, Notification, powerMonitor, webContents } from 'electron'
import { isResourceWindowVisible } from '../window/visibility/resource-view-admission'
import { readDesktopAwayState } from '../notifications/desktop-away-state'
import { showDesktopNotification } from '../notifications/desktop-notification'
import type { RuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import { electronRendererWindows } from './electron-renderer-windows'
import { translateMain } from '../i18n/main-i18n'
import { encodeRepoIconPng } from './electron-repo-icon-png'
<<<<<<< HEAD
import { fetchWithElectronManualRedirects } from './electron-manual-redirect-fetch'
import { deliverNativeNotification } from '../ipc/notifications/native-notification-delivery'
import { getDefaultNotificationSettings } from '../../shared/notifications/notification-settings-defaults'
=======
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import { electronBrowserTabFaviconFetch } from './electron-browser-tab-favicon-fetch'
import { holdPowerSaveBlocker } from '../power/power-save-blocker-hold'
import {
  type ChosenNotificationSound,
  resolveChosenNotificationSound
} from './electron-notification-chosen-sound'
import { retainNotificationUntilRelease } from '../ipc/notifications/native-notification-lifecycle'
import {
  type NotificationClickRoute,
  openNotificationClickRoute,
  resolveChatNoticeClickRoute
} from '../ipc/notifications/notification-click-route'

function openOnClick(notification: Notification, route: NotificationClickRoute): void {
  const click = (): void => {
    release()
    openNotificationClickRoute(route)
  }
  // Retained so the click listener outlives garbage collection until the banner leaves.
  const release = retainNotificationUntilRelease(notification, () => {
    notification.removeListener('click', click)
    notification.removeListener('failed', release)
  })
  notification.once('click', click)
  notification.once('failed', release)
}

export const electronRuntimeDesktopSurface: RuntimeDesktopSurface = {
  translateNotification: translateMain,
  isAwayForMobileNotifications: () => readDesktopAwayState(powerMonitor),
  showNotification: ({ title, body, sound, target, worktreeId, paneKey }) => {
    if (!Notification.isSupported()) {
      return false
    }
    const clickRoute = resolveChatNoticeClickRoute(worktreeId, paneKey)
    const show = ({ silent, play }: ChosenNotificationSound): void => {
      if (target) {
        // Reuse agent-alert click routing so the banner opens the run's session.
        void deliverNativeNotification(
          { source: 'agent-task-complete', ...target },
          { title, body, silent },
          getDefaultNotificationSettings()
        )
      } else {
        const notification = new Notification({ title, body, silent })
        if (clickRoute) {
          openOnClick(notification, clickRoute)
        }
        showDesktopNotification(notification)
      }
      play?.()
    }
    const chosen = resolveChosenNotificationSound(sound)
    if (chosen instanceof Promise) {
      void chosen.then(show)
    } else {
      show(chosen)
    }
    return true
  },
  hasFocusedWindow: () => BrowserWindow.getFocusedWindow() !== null,
  sendToRenderers: (channel, payload) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed()) {
        continue
      }
      try {
        window.webContents.send(channel, payload)
      } catch {
        // A renderer can disappear between isDestroyed() and send().
      }
    }
  },
  ...electronRendererWindows,
  holdDisplayAwake: () => holdPowerSaveBlocker('prevent-display-sleep'),
  readScreenState: () => {
    // The shortest display-sleep setting is a minute, so a shorter idle can't mean a sleeping display.
    const state = powerMonitor.getSystemIdleState(60)
    return state === 'locked' || state === 'idle' ? state : 'active'
  },
  onScreenLocked: (listener) => {
    powerMonitor.on('lock-screen', listener)
    return () => powerMonitor.off('lock-screen', listener)
  },
  isResourceViewVisible: (rendererId) => {
    const renderer = webContents.fromId(rendererId)
    return isResourceWindowVisible(renderer ? BrowserWindow.fromWebContents(renderer) : null)
  },
  // Phone icons (repo icons, browser tab favicons) are fetched and shrunk to data URLs here.
  encodeRepoIconPng,
  browserTabFaviconFetch: electronBrowserTabFaviconFetch
}

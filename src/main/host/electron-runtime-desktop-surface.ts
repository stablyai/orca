import { BrowserWindow, Notification, powerMonitor, webContents } from 'electron'
import { isResourceWindowVisible } from '../window/visibility/resource-view-admission'
import { readDesktopAwayState } from '../notifications/desktop-away-state'
import {
  closeDesktopNotification,
  showDesktopNotification
} from '../notifications/desktop-notification'
import type { RuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import { electronRendererWindows } from './electron-renderer-windows'
import { translateMain } from '../i18n/main-i18n'
import { encodeRepoIconPng } from './electron-repo-icon-png'
import { electronBrowserTabFaviconFetch } from './electron-browser-tab-favicon-fetch'
import { holdPowerSaveBlocker } from '../power/power-save-blocker-hold'
import {
  type ChosenNotificationSound,
  resolveChosenNotificationSound
} from './electron-notification-chosen-sound'
import { retainNotificationUntilRelease } from '../ipc/notifications/native-notification-lifecycle'
import {
  macosPaneNotificationGroup,
  removeMacosPaneNotifications
} from '../ipc/notifications/macos-notification-center'
import { botItemUidOfPaneKey } from '#shared/bots/chats/bot-notification-pane-keys'
import {
  type OwnerNoticeClickTarget,
  dismissWorkspaceOverlaysIn,
  openNotificationClickRoute,
  resolveOwnerNoticeClickTarget
} from '../ipc/notifications/notification-click-route'
import { screencastHostDisplay } from '../browser/cdp/screencast/browser-screencast-host-scale'
import { routeBotOpenInMain } from '../window/ownership/bot-open-routing'

// Both bot items and keyed plugin notices can be retired while a banner is showing.
const dismissibleBanners = new Map<Notification, { paneKey: string; release: () => void }>()

function closeBanners(paneKey: string): void {
  for (const [notification, banner] of dismissibleBanners) {
    if (banner.paneKey === paneKey) {
      closeDesktopNotification(notification)
      banner.release()
    }
  }
}

function retainBanner(
  notification: Notification,
  target: OwnerNoticeClickTarget | null
): () => void {
  const click = (): void => {
    release()
    if (!target) {
      return
    }
    void (target.kind === 'bot'
      ? routeBotOpenInMain(target.request, dismissWorkspaceOverlaysIn)
      : openNotificationClickRoute(target.route))
  }
  // Keep the native handle until a click, close, failure or explicit dismissal.
  const release = retainNotificationUntilRelease(notification, () => {
    notification.removeListener('click', click)
    notification.removeListener('failed', release)
    dismissibleBanners.delete(notification)
  })
  notification.once('click', click)
  notification.once('failed', release)
  return release
}

export const electronRuntimeDesktopSurface: RuntimeDesktopSurface = {
  translateNotification: translateMain,
  isAwayForMobileNotifications: () => readDesktopAwayState(powerMonitor),
  showNotification: ({ id, title, body, sound, worktreeId, paneKey, botId }) => {
    if (!Notification.isSupported()) {
      return false
    }
    const clickTarget = resolveOwnerNoticeClickTarget({ worktreeId, paneKey, botId })
    const pluginKey = id?.startsWith('plugin:') ? id : undefined
    const bannerKey = pluginKey ?? (botItemUidOfPaneKey(paneKey) ? paneKey : undefined)
    if (pluginKey) {
      closeBanners(pluginKey)
    }
    const chosen = resolveChosenNotificationSound(sound)
    const notification = new Notification({
      title,
      body,
      silent: chosen instanceof Promise || chosen.silent,
      ...(bannerKey ? macosPaneNotificationGroup(bannerKey, id) : {})
    })
    if (clickTarget || bannerKey) {
      const release = retainBanner(notification, clickTarget)
      if (bannerKey) {
        dismissibleBanners.set(notification, { paneKey: bannerKey, release })
      }
    }
    const show = ({ silent, play }: ChosenNotificationSound): void => {
      // An answer can retire the item while macOS checks sound authorization.
      if (bannerKey && !dismissibleBanners.has(notification)) {
        return
      }
      if (chosen instanceof Promise) {
        notification.silent = silent
      }
      showDesktopNotification(notification)
      play?.()
    }
    if (chosen instanceof Promise) {
      void chosen.then(show)
    } else {
      show(chosen)
    }
    return true
  },
  removeNotifications: (paneKey, ids) => {
    closeBanners(paneKey)
    removeMacosPaneNotifications(paneKey, ids)
  },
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
  ...screencastHostDisplay,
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

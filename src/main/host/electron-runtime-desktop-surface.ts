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
import { botItemUidOfPaneKey } from '../../shared/bots/chats/bot-notification-pane-keys'
import {
  type OwnerNoticeClickTarget,
  dismissWorkspaceOverlaysIn,
  openNotificationClickRoute,
  resolveOwnerNoticeClickTarget
} from '../ipc/notifications/notification-click-route'
import { screencastHostDisplay } from '../browser/cdp/screencast/browser-screencast-host-scale'
import { routeBotOpenInMain } from '../window/ownership/bot-open-routing'

// Shown banners about a bot's item: once it is answered they are closed here.
const itemBanners = new Map<Notification, { paneKey: string; release: () => void }>()

function openOnClick(notification: Notification, target: OwnerNoticeClickTarget): () => void {
  const click = (): void => {
    release()
    void (target.kind === 'bot'
      ? routeBotOpenInMain(target.request, dismissWorkspaceOverlaysIn)
      : openNotificationClickRoute(target.route))
  }
  // Retained so the click listener outlives garbage collection until the banner leaves.
  const release = retainNotificationUntilRelease(notification, () => {
    notification.removeListener('click', click)
    notification.removeListener('failed', release)
    itemBanners.delete(notification)
  })
  notification.once('click', click)
  notification.once('failed', release)
  return release
}

export const electronRuntimeDesktopSurface: RuntimeDesktopSurface = {
  forwardConversationReference: async (method, request, options) => {
    const { forwardConversationReference } =
      await import('../ai-vault/conversation-reference-routing')
    return forwardConversationReference(method, request, options)
  },
  translateNotification: translateMain,
  isAwayForMobileNotifications: () => readDesktopAwayState(powerMonitor),
  showNotification: ({ id, title, body, sound, worktreeId, paneKey, botId }) => {
    if (!Notification.isSupported()) {
      return false
    }
    const clickTarget = resolveOwnerNoticeClickTarget({ worktreeId, paneKey, botId })
    const itemPaneKey = botItemUidOfPaneKey(paneKey) ? paneKey : undefined
    const chosen = resolveChosenNotificationSound(sound)
    const notification = new Notification({
      title,
      body,
      silent: chosen instanceof Promise || chosen.silent,
      ...(itemPaneKey ? macosPaneNotificationGroup(itemPaneKey, id) : {})
    })
    if (clickTarget) {
      const release = openOnClick(notification, clickTarget)
      if (itemPaneKey) {
        itemBanners.set(notification, { paneKey: itemPaneKey, release })
      }
    }
    const show = ({ silent, play }: ChosenNotificationSound): void => {
      // An answer can retire the item while macOS checks sound authorization.
      if (clickTarget && itemPaneKey && !itemBanners.has(notification)) {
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
    for (const [notification, banner] of itemBanners) {
      if (banner.paneKey === paneKey) {
        closeDesktopNotification(notification)
        banner.release()
      }
    }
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

import { BrowserWindow, Notification, powerMonitor, webContents } from 'electron'
import { confirmPluginAction } from '../plugins/consent/plugin-action-confirmation'
import { isResourceWindowVisible } from '../window/visibility/resource-view-admission'
import { readDesktopAwayState } from '../notifications/desktop-away-state'
import { showDesktopNotification } from '../notifications/desktop-notification'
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
  type OwnerNoticeClickTarget,
  openNotificationClickRoute,
  resolveOwnerNoticeClickTarget
} from '../ipc/notifications/notification-click-route'
import { routeBotOpenInMain } from '../window/ownership/bot-open-routing'

function openOnClick(notification: Notification, target: OwnerNoticeClickTarget): void {
  const click = (): void => {
    release()
    void (target.kind === 'bot'
      ? routeBotOpenInMain(target.request)
      : openNotificationClickRoute(target.route))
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
  async confirmBotCreation(windowId, name, agent, signal) {
    const { answer } = await confirmPluginAction(
      BrowserWindow.fromId(windowId),
      {
        message: translateMain('bots.cliCreate.message', 'Create a bot on this computer?'),
        detail: translateMain(
          'bots.cliCreate.detail',
          'A local command wants to create “{{name}}” using {{agent}} and start its first chat.',
          { name, agent }
        ),
        confirmLabel: translateMain('bots.cliCreate.confirm', 'Create bot')
      },
      signal
    )
    return answer === 'allowed'
  },
  isAwayForMobileNotifications: () => readDesktopAwayState(powerMonitor),
  showNotification: ({ title, body, sound, worktreeId, paneKey, botId }) => {
    if (!Notification.isSupported()) {
      return false
    }
    const clickTarget = resolveOwnerNoticeClickTarget({ worktreeId, paneKey, botId })
    const show = ({ silent, play }: ChosenNotificationSound): void => {
      const notification = new Notification({ title, body, silent })
      if (clickTarget) {
        openOnClick(notification, clickTarget)
      }
      showDesktopNotification(notification)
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

import { BrowserWindow, ipcMain, Notification, type WebContents } from 'electron'
import type { QuiboNoticeSettings, QuiboNoticeTarget } from '../../shared/quibo/needs-you-notices'
import { markdownPlainText } from '../../shared/markdown/markdown-plain-text'
import { translateMain } from '../i18n/main-i18n'
import { showDesktopNotification } from '../notifications/desktop-notification'
import type { NeedsYouItem } from '../quibo-control-room/needs-you-notices/needs-you-news'
import { createNeedsYouWatch } from '../quibo-control-room/needs-you-notices/needs-you-watch'
import { isBackgroundLaunch } from '../window/activation/foreground-activation-policy'
import { safelyRevealWindow } from '../window/activation/focus-existing-window'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { retainNotificationUntilRelease } from './notifications/native-notification-lifecycle'
import { isFullTrustUIRenderer } from './ui'

/** More at once, as after a lost connection, become one notification. */
const MAX_SEPARATE = 3
const MAX_BODY_CHARS = 180

let settings: QuiboNoticeSettings = { enabled: false, whileFocused: false }
let page: WebContents | null = null

function show(title: string, body: string, target: QuiboNoticeTarget): void {
  const notification = new Notification({ title, body: body.slice(0, MAX_BODY_CHARS) })
  const release = retainNotificationUntilRelease(notification)
  notification.on('failed', release)
  notification.on('click', () => {
    release()
    const window = page && !page.isDestroyed() ? BrowserWindow.fromWebContents(page) : null
    if (page && window) {
      safelyRevealWindow(window)
      page.send('quiboNotices:open', target)
    }
  })
  void showDesktopNotification(notification)
}

function announce(orgName: string, news: readonly NeedsYouItem[]): void {
  if (isBackgroundLaunch()) {
    return
  }
  const inFront = BrowserWindow.getFocusedWindow() !== null
  if (!settings.enabled || (inFront && !settings.whileFocused) || !Notification.isSupported()) {
    return
  }
  const needsYou = translateMain('quibo.notices.needsYou', 'Needs you')
  if (news.length > MAX_SEPARATE) {
    const labels = news.map(({ label }) => label).join(', ')
    show(`${orgName} · ${needsYou} (${news.length})`, labels, { orgName })
    return
  }
  for (const { label, detail } of news) {
    show(`${orgName} · ${needsYou}`, detail ? `${label}\n${markdownPlainText(detail)}` : label, {
      orgName
    })
  }
}

const watch = createNeedsYouWatch(announce)

/** The page's own refresh stops while its window is hidden, so this process follows the engines. */
export function registerQuiboNoticeHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('quiboNotices:configure', (event, next: QuiboNoticeSettings) => {
    if (!isFullTrustUIRenderer(event.sender)) {
      throw new Error('This page cannot ask for notifications.')
    }
    page = event.sender
    settings = { enabled: next.enabled === true, whileFocused: next.whileFocused === true }
    return watch.refresh()
  })
}

import {
  app,
  globalShortcut,
  ipcMain,
  Notification,
  powerMonitor,
  type IpcMainEvent,
  type WebContents
} from 'electron'
import { translateMain } from '../i18n/main-i18n'
import type { Store } from '../persistence/loading-store/store'
import {
  focusedFullWindow,
  fullAppWindows,
  isAppWindowRendererCrashed,
  type AppWindowEntry
} from '../window/app-window-registry'
import { isBackgroundLaunch } from '../window/activation/foreground-activation-policy'
import {
  NATIVE_CHAT_APPSHOT_CHANNEL,
  NATIVE_CHAT_COMPOSER_USED_CHANNEL,
  nativeChatAppshotSupported
} from '#shared/native-chat/appshot/native-chat-appshot'
import { NativeChatAppshotController } from './native-chat-appshot-controller'
import { NativeChatAppshotRecipient } from './native-chat-appshot-recipient'

const supported = (): boolean =>
  nativeChatAppshotSupported(process.platform, process.getSystemVersion())

async function pickWindow(signal: AbortSignal): Promise<unknown> {
  const { pickDesktopWindow } = await import('../computer/sidecar-transport/sidecar-client')
  return pickDesktopWindow('Appshot', signal)
}

const appshotWindow = (entry: AppWindowEntry) => ({
  webContentsId: entry.webContentsId,
  crashed: isAppWindowRendererCrashed(entry),
  contents: entry.window.webContents
})

// A system notification, because another app is in front and no Orca window may be open.
function notifyNoChat(): void {
  try {
    new Notification({
      title: 'Appshot',
      body: translateMain('nativeChat.appshot.noChat', 'Open a chat in Orca to attach an Appshot.')
    }).show()
  } catch {
    console.warn('[appshot] no chat window to attach to')
  }
}

/** Registers the opt-in Appshot shortcut from settings until quit. macOS desktop launches only:
 *  background and headless launches never get a capture shortcut. */
export function startNativeChatAppshot(
  store: Pick<Store, 'getSettings' | 'onSettingsChanged'>
): void {
  if (process.platform !== 'darwin' || isBackgroundLaunch()) {
    return
  }
  const recipient = new NativeChatAppshotRecipient(
    () => fullAppWindows().map(appshotWindow),
    () => {
      const entry = focusedFullWindow()
      return entry ? appshotWindow(entry) : null
    }
  )
  const watched = new WeakSet<WebContents>()
  const watchReload = (contents: WebContents): void => {
    if (!watched.has(contents)) {
      const { id } = contents
      watched.add(contents)
      contents.on('did-navigate', () => recipient.reloaded(id))
    }
  }
  const onChatUsed = ({ sender }: IpcMainEvent): void => {
    recipient.chatUsed(sender.id)
    watchReload(sender)
  }
  ipcMain.on(NATIVE_CHAT_COMPOSER_USED_CHANNEL, onChatUsed)
  const controller = new NativeChatAppshotController({
    supported,
    register: (accelerator, run) => {
      try {
        return globalShortcut.register(accelerator, run)
      } catch {
        return false
      }
    },
    unregister: (accelerator) => globalShortcut.unregister(accelerator),
    pick: pickWindow,
    hasRecipient: () => {
      const window = recipient.startPick()
      if (window) {
        watchReload(window.contents)
      }
      return window !== null
    },
    send: (payload) => {
      const window = recipient.current()
      window?.contents.send(NATIVE_CHAT_APPSHOT_CHANNEL, payload)
      return window !== null
    },
    notifyNoChat
  })
  controller.apply(store.getSettings())
  const stop = store.onSettingsChanged((updates, settings) => {
    if ('nativeChatAppshotEnabled' in updates || 'nativeChatAppshotShortcut' in updates) {
      controller.apply(settings)
    }
  })
  const cancel = (): void => controller.cancel()
  powerMonitor.on('lock-screen', cancel)
  powerMonitor.on('suspend', cancel)
  app.once('will-quit', () => {
    stop()
    ipcMain.off(NATIVE_CHAT_COMPOSER_USED_CHANNEL, onChatUsed)
    powerMonitor.off('lock-screen', cancel)
    powerMonitor.off('suspend', cancel)
    controller.dispose()
  })
}

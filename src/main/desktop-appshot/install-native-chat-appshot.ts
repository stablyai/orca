import { app, globalShortcut, powerMonitor } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import { focusedFullWindow } from '../window/app-window-registry'
import { isBackgroundLaunch } from '../window/activation/foreground-activation-policy'
import {
  NATIVE_CHAT_APPSHOT_CHANNEL,
  nativeChatAppshotSupported,
  type NativeChatAppshotPayload
} from '../../shared/native-chat/appshot/native-chat-appshot'
import { NativeChatAppshotController } from './native-chat-appshot-controller'

const supported = (): boolean =>
  nativeChatAppshotSupported(process.platform, process.getSystemVersion())

async function pickWindow(signal: AbortSignal): Promise<unknown> {
  const { pickDesktopWindow } = await import('../computer/sidecar-transport/sidecar-client')
  return pickDesktopWindow('Appshot', signal)
}

/** To the window whose chat was used last: another app is in front while a window is picked. */
function send(payload: NativeChatAppshotPayload): boolean {
  const contents = focusedFullWindow()?.window.webContents
  if (!contents || contents.isDestroyed()) {
    return false
  }
  contents.send(NATIVE_CHAT_APPSHOT_CHANNEL, payload)
  return true
}

/** Registers the opt-in Appshot shortcut from settings until quit. macOS desktop launches only:
 *  background and headless launches never get a capture shortcut. */
export function startNativeChatAppshot(
  store: Pick<Store, 'getSettings' | 'onSettingsChanged'>
): void {
  if (process.platform !== 'darwin' || isBackgroundLaunch()) {
    return
  }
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
    send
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
    powerMonitor.off('lock-screen', cancel)
    powerMonitor.off('suspend', cancel)
    controller.dispose()
  })
}

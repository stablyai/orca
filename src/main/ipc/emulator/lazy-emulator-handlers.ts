import { app, BrowserWindow, ipcMain, session } from 'electron'
import { installServeSimControlOriginPolicy } from '../../emulator/serve-sim-control-origin'
import { registerEmulatorHandlerGroup } from './emulator-handler-group'
import { isTrustedClipboardSender } from '../../window/clipboard/clipboard-ipc-sender-trust'
import { setAndroidHostClipboard } from '../../emulator/android/android-host-clipboard'
import {
  setSimulatorHostClipboard,
  stopSimulatorClipboardWatches
} from '../../emulator/simulator-host-clipboard'

export function registerLazyEmulatorHandlers(
  resolveIosVideoStreamUrl: (deviceId: string) => string | null | undefined,
  resolveIosDeviceForStreamUrl: (streamUrl: string) => string | null | undefined,
  androidClipboardSyncEnabled: () => boolean,
  iosClipboardSyncEnabled: () => boolean,
  onIosClipboardSyncTurnedOff: (stop: () => void) => void
): void {
  installServeSimControlOriginPolicy(
    session.defaultSession,
    app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
  )
  const writeHostClipboard = (
    text: string,
    shouldWrite?: () => boolean | Promise<boolean>,
    afterWrite?: () => unknown
  ): Promise<boolean> =>
    import('../../window/clipboard/clipboard-text-publisher')
      .then(({ publishClipboardText }) =>
        publishClipboardText(text, 'ordinary', shouldWrite, afterWrite)
      )
      .then(
        () => true,
        () => {
          // The cause can name platform state, and the copied text must never reach a log.
          console.warn('[emulator] could not write a device copy to the clipboard of this computer')
          return false
        }
      )
  setAndroidHostClipboard({ enabled: androidClipboardSyncEnabled, write: writeHostClipboard })
  setSimulatorHostClipboard({ enabled: iosClipboardSyncEnabled, write: writeHostClipboard })
  onIosClipboardSyncTurnedOff(stopSimulatorClipboardWatches)
  const isWindow = (sender: Electron.WebContents) => !!BrowserWindow.fromWebContents(sender)
  registerEmulatorHandlerGroup(
    ipcMain,
    { isWindow, isTrustedClipboardSender },
    resolveIosVideoStreamUrl,
    resolveIosDeviceForStreamUrl,
    false
  )

  let touchHandler: ((touch: unknown) => void) | null = null
  let touchPromise: Promise<(touch: unknown) => void> | null = null
  ipcMain.removeAllListeners('emulator:scrcpyTouch')
  ipcMain.on('emulator:scrcpyTouch', (event, touch: unknown) => {
    if (!isWindow(event.sender)) {
      return
    }
    if (touchHandler) {
      touchHandler(touch)
      return
    }
    if (!touchPromise) {
      touchPromise = import('./emulator-scrcpy-touch')
        .then(({ handleEmulatorScrcpyTouch }) => {
          touchHandler = handleEmulatorScrcpyTouch
          return handleEmulatorScrcpyTouch
        })
        .catch((error: unknown) => {
          touchPromise = null
          throw error
        })
    }
    void touchPromise.then(
      (handle) => handle(touch),
      (error: unknown) => console.warn('[emulator] failed to load scrcpy touch handler:', error)
    )
  })
}

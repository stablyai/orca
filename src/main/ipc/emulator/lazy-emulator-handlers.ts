import type { ResolveEmulatorShareSource } from './emulator-device-sharing'
import { sharedAndroidDevices } from '../../emulator/android/shared-android-devices'
import { app, ipcMain, session } from 'electron'
import { installServeSimControlOriginPolicy } from '../../emulator/serve-sim-control-origin'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import { setAndroidHostClipboard } from '../../emulator/android/android-host-clipboard'

export const EMULATOR_IPC_CHANNELS = [
  'emulator:frameStreamStart',
  'emulator:frameStreamStop',
  'emulator:videoStreamStart',
  'emulator:videoStreamStop',
  'emulator:deviceShare',
  'emulator:scrcpyKeyboard'
] as const

export function registerLazyEmulatorHandlers(
  resolveSource: ResolveEmulatorShareSource,
  resolveIosVideoStreamUrl: (deviceId: string) => string | null | undefined,
  androidClipboardSyncEnabled: () => boolean
): void {
  installServeSimControlOriginPolicy(
    session.defaultSession,
    app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
  )
  setAndroidHostClipboard({
    enabled: androidClipboardSyncEnabled,
    write: (text) =>
      import('../../window/clipboard/clipboard-text-publisher')
        .then(({ publishClipboardText }) => publishClipboardText(text, 'ordinary'))
        .then(
          () => true,
          () => {
            // The cause can name platform state, and the copied text must never reach a log.
            console.warn('[emulator] could not write the Android clipboard to this computer')
            return false
          }
        )
  })
  registerLazyIpcHandleGroup(EMULATOR_IPC_CHANNELS, async (ipc) => {
    const [
      { registerEmulatorFrameStreamHandlers },
      { registerEmulatorVideoStreamHandlers },
      { registerEmulatorScrcpyKeyboardHandler },
      { pairedForwardAvccUrl }
    ] = await Promise.all([
      import('./emulator-frame-stream'),
      import('./emulator-video-stream'),
      import('./emulator-scrcpy-keyboard'),
      import('../../emulator/paired-emulator-video-url')
    ])
    const { registerDeviceSharing } = await import('./emulator-device-sharing')
    registerDeviceSharing(ipc, resolveSource)
    registerEmulatorFrameStreamHandlers(ipc)
    registerEmulatorVideoStreamHandlers(
      (id, streamUrl) =>
        sharedAndroidDevices.ownsUrl(streamUrl)
          ? streamUrl
          : (pairedForwardAvccUrl(streamUrl) ?? resolveIosVideoStreamUrl(id)),
      ipc
    )
    registerEmulatorScrcpyKeyboardHandler(ipc)
  })

  let touchHandler: ((event: Electron.IpcMainEvent, touch: unknown) => void) | null = null
  let touchPromise: Promise<(event: Electron.IpcMainEvent, touch: unknown) => void> | null = null
  ipcMain.removeAllListeners('emulator:scrcpyTouch')
  ipcMain.on('emulator:scrcpyTouch', (event, touch: unknown) => {
    if (touchHandler) {
      touchHandler(event, touch)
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
      (handle) => handle(event, touch),
      (error: unknown) => console.warn('[emulator] failed to load scrcpy touch handler:', error)
    )
  })
}

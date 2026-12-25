import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { ResolveEmulatorShareSource } from './emulator-device-sharing'
import { sharedAndroidDevices } from '../../emulator/android/shared-android-devices'
import { app, ipcMain, session } from 'electron'
import { installServeSimControlOriginPolicy } from '../../emulator/serve-sim-control-origin'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import { setAndroidHostClipboard } from '../../emulator/android/android-host-clipboard'
import {
  setSimulatorHostClipboard,
  stopSimulatorClipboardWatches
} from '../../emulator/simulator-host-clipboard'

type EmulatorRuntime = Pick<OrcaRuntimeService, 'emulatorAttach' | 'getEmulatorBridge'>

export const EMULATOR_IPC_CHANNELS = [
  'emulator:frameStreamStart',
  'emulator:frameStreamStop',
  'emulator:videoStreamStart',
  'emulator:videoStreamStop',
  'emulator:deviceShare',
  'emulator:scrcpyKeyboard'
] as const

export function registerLazyEmulatorHandlers(
  runtime: EmulatorRuntime,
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
    registerDeviceSharing(ipc, createShareSourceResolver(runtime))
    registerEmulatorFrameStreamHandlers(resolveIosDeviceForStreamUrl, ipc)
    registerEmulatorVideoStreamHandlers(
      (id, streamUrl) =>
        sharedAndroidDevices.ownsUrl(streamUrl)
          ? streamUrl
          : (pairedForwardAvccUrl(streamUrl) ??
            runtime.getEmulatorBridge()?.getIosVideoStreamUrl(id)),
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

function createShareSourceResolver(runtime: EmulatorRuntime): ResolveEmulatorShareSource {
  return async (device, backend) => {
    const result = await runtime.emulatorAttach({ device, backend, focus: false })
    const info = result.info
    if (!info || info.backend !== backend) {
      throw new Error('The selected device could not be opened.')
    }
    if (backend === 'ios') {
      const { deriveAvccUrlFromStreamUrl } =
        await import('../../emulator/serve-sim-detached-session')
      const url = deriveAvccUrlFromStreamUrl(info.streamUrl)
      if (!url || !info.wsUrl) {
        throw new Error('The simulator did not provide a video and control connection.')
      }
      return {
        device: info.deviceUdid,
        url,
        wsUrl: info.wsUrl,
        typeSimulator: async (text: string) => {
          const bridge = runtime.getEmulatorBridge()
          if (!bridge) {
            throw new Error('The shared simulator session ended.')
          }
          await bridge.typeSharedSimulator(info, text)
        }
      }
    }
    const { scrcpyVideoRegistry } = await import('../../emulator/scrcpy-video-registry')
    return {
      device: info.deviceUdid,
      url: await scrcpyVideoRegistry.pairedUrl(info.deviceUdid)
    }
  }
}

import type { IpcMainInvokeEvent, WebContents } from 'electron'
import {
  BACKEND_EMULATOR_INVOKES,
  EMULATOR_IPC_CHANNELS
} from '#shared/backend/backend-emulator-ipc-channels'
import { registerLazyIpcGroup, type IpcHandleRegistrar } from '../lazy-ipc-group'

export type EmulatorSenderTrust = {
  isWindow(sender: WebContents): boolean
  isTrustedClipboardSender(event: IpcMainInvokeEvent): boolean
}

export function registerEmulatorHandlerGroup(
  registrar: IpcHandleRegistrar,
  trust: EmulatorSenderTrust,
  resolveIosVideoStreamUrl: (deviceId: string) => string | null | undefined,
  resolveIosDeviceForStreamUrl: (streamUrl: string) => string | null | undefined,
  invokeTouch: boolean
): void {
  registerLazyIpcGroup(
    registrar,
    invokeTouch ? BACKEND_EMULATOR_INVOKES : EMULATOR_IPC_CHANNELS,
    async (ipc) => {
      const [
        { registerEmulatorFrameStreamHandlers },
        { registerEmulatorVideoStreamHandlers },
        { registerEmulatorScrcpyKeyboardHandler },
        { pairedForwardAvccUrl },
        touch
      ] = await Promise.all([
        import('./emulator-frame-stream'),
        import('./emulator-video-stream'),
        import('./emulator-scrcpy-keyboard'),
        import('../../emulator/paired-emulator-video-url'),
        invokeTouch ? import('./emulator-scrcpy-touch') : null
      ])
      registerEmulatorFrameStreamHandlers(resolveIosDeviceForStreamUrl, ipc, trust)
      registerEmulatorVideoStreamHandlers(
        (id, streamUrl) => pairedForwardAvccUrl(streamUrl) ?? resolveIosVideoStreamUrl(id),
        ipc,
        trust
      )
      registerEmulatorScrcpyKeyboardHandler(ipc, trust)
      if (touch) {
        ipc.handle('emulator:scrcpyTouch', (event, value) => {
          if (trust.isWindow(event.sender)) {
            touch.handleEmulatorScrcpyTouch(value)
          }
        })
      }
    }
  )
}

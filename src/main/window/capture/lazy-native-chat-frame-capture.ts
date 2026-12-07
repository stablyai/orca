import { ipcMain } from 'electron'
import { registerLazyIpcHandleGroup } from '../../ipc/lazy-ipc-handle-group'

const CHANNEL = 'nativeChat:captureFrame'

/** Registers the frame-capture channel now and loads its module on the first capture, so startup
 *  never parses it. */
export function registerLazyNativeChatFrameCaptureHandler(): void {
  ipcMain.removeHandler(CHANNEL)
  registerLazyIpcHandleGroup([CHANNEL], async (ipc) => {
    const mod = await import('./native-chat-frame-capture')
    mod.registerNativeChatFrameCaptureChannel(ipc)
  })
}

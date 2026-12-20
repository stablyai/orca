import { ipcMain } from 'electron'
import { registerLazyIpcHandleGroup } from '../../ipc/lazy-ipc-handle-group'

const CHANNEL = 'nativeChat:captureFrame'
const SCREENSHOT_CHANNEL = 'nativeChat:captureInteractiveScreenshot'

/** Registers capture channels now and loads their modules on first use, so startup never parses them. */
export function registerLazyNativeChatFrameCaptureHandler(): void {
  ipcMain.removeHandler(CHANNEL)
  ipcMain.removeHandler(SCREENSHOT_CHANNEL)
  registerLazyIpcHandleGroup([CHANNEL], async (ipc) => {
    const mod = await import('./native-chat-frame-capture')
    mod.registerNativeChatFrameCaptureChannel(ipc)
  })
  registerLazyIpcHandleGroup([SCREENSHOT_CHANNEL], async (ipc) => {
    const screenshot = await import('./native-chat-screenshot-capture')
    screenshot.registerNativeChatScreenshotChannel(ipc)
  })
}

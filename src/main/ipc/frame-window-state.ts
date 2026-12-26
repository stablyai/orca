import { BrowserWindow, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type { FrameMainWindowState } from '../../shared/diagnostics/frame-window-state'
import { readGpuProcessActivity } from '../diagnostics/gpu-process-activity'

export function registerFrameWindowStateHandler(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('diagnostics:readFrameWindowState', (event): FrameMainWindowState => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const live = win && !win.isDestroyed() ? win : null
    return {
      readAt: Date.now(),
      window: live
        ? {
            isVisible: live.isVisible(),
            isFocused: live.isFocused(),
            isMinimized: live.isMinimized(),
            backgroundThrottling: event.sender.getBackgroundThrottling()
          }
        : null,
      gpu: readGpuProcessActivity()
    }
  })
}

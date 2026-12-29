import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { isFullTrustRendererSender } from '../renderer-requests/main-renderer-sender-trust'

export function registerExternalAppLinkHandler(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('shell:openExternalAppLink', async (event, rawUrl: unknown): Promise<void> => {
    // Why: only an app window hosts the prompt, and only its answer may launch another app.
    if (!isFullTrustRendererSender(event.sender)) {
      return
    }
    const { requestTerminalExternalAppLaunch } =
      await import('../../browser/guest-lifecycle/prompts/browser-external-app-launch')
    requestTerminalExternalAppLaunch(event.sender, rawUrl)
  })
}

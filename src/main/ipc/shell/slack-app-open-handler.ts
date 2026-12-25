import { app, ipcMain, shell } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { slackAppLinkOf } from '../../../shared/connectors/slack-app-link'

/** Answers whether the Slack app took the link; on false the caller opens the browser. */
export function registerSlackAppOpenHandler(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('shell:openInSlackApp', async (_event, webUrl: string): Promise<boolean> => {
    // On Linux openExternal succeeds once xdg-open starts, so a failed launch could not fall back.
    if (process.platform === 'linux') {
      return false
    }
    const appLink = slackAppLinkOf(webUrl)
    if (!appLink || app.getApplicationNameForProtocol(appLink) === '') {
      return false
    }
    try {
      await shell.openExternal(appLink)
      return true
    } catch {
      return false
    }
  })
}

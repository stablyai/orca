import { webContents } from 'electron'
import type { PRRefreshRendererPort } from '../github/pull-requests/refresh/pr-refresh-renderer-port'
import { sendToAllAppRendererWindows } from '../window/app-window-routing'

export const electronPRRefreshRenderer: PRRefreshRendererPort = {
  isRendererOpen: (webContentsId) => {
    const contents = webContents.fromId(webContentsId)
    return contents !== undefined && !contents.isDestroyed()
  },
  sendToTrustedUI: (channel, payload) => {
    sendToAllAppRendererWindows(channel, payload)
  }
}

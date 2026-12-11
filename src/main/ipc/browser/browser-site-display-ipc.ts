import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { isBrowserPageZoomDirection } from '../../../shared/browser/site-settings/browser-page-zoom'
import {
  isBrowserSiteColorScheme,
  type BrowserPageSiteDisplay
} from '../../../shared/browser/site-settings/browser-site-display'

const loadController = async () =>
  (await import('../../browser/site-settings/display/browser-site-display-controller'))
    .browserSiteDisplayController

/** Site zoom, appearance, and fit-width for a browser page; pageGuestId gates trust. */
export function registerBrowserSiteDisplayHandlers(
  pageGuestId: (event: IpcMainInvokeEvent, browserPageId: unknown) => number | null,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler('browser:getPageSiteDisplay')
    ipcMain.removeHandler('browser:zoomPage')
    ipcMain.removeHandler('browser:setPageSiteColorScheme')
    ipcMain.removeHandler('browser:setPageSiteFitWidth')
  }

  ipc.handle(
    'browser:getPageSiteDisplay',
    async (event, args: { browserPageId: string }): Promise<BrowserPageSiteDisplay | null> => {
      const guestId = pageGuestId(event, args?.browserPageId)
      return guestId === null ? null : (await loadController()).getPageDisplay(guestId)
    }
  )

  ipc.handle(
    'browser:zoomPage',
    async (
      event,
      args: { browserPageId: string; direction: unknown }
    ): Promise<BrowserPageSiteDisplay | null> => {
      const guestId = pageGuestId(event, args?.browserPageId)
      const { direction } = args
      if (guestId === null || !isBrowserPageZoomDirection(direction)) {
        return null
      }
      return (await loadController()).zoomPage(guestId, direction)
    }
  )

  ipc.handle(
    'browser:setPageSiteColorScheme',
    async (
      event,
      args: { browserPageId: string; colorScheme: unknown }
    ): Promise<BrowserPageSiteDisplay | null> => {
      const guestId = pageGuestId(event, args?.browserPageId)
      const { colorScheme } = args
      if (guestId === null || (colorScheme !== null && !isBrowserSiteColorScheme(colorScheme))) {
        return null
      }
      return (await loadController()).setColorScheme(guestId, colorScheme)
    }
  )

  ipc.handle(
    'browser:setPageSiteFitWidth',
    async (
      event,
      args: { browserPageId: string; fitWidth: unknown }
    ): Promise<BrowserPageSiteDisplay | null> => {
      const guestId = pageGuestId(event, args?.browserPageId)
      if (guestId === null || typeof args.fitWidth !== 'boolean') {
        return null
      }
      return (await loadController()).setFitWidth(guestId, args.fitWidth)
    }
  )
}

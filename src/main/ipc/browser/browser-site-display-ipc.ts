import { ipcMain, webContents, type IpcMainInvokeEvent } from 'electron'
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
  pageGuestId: (event: IpcMainInvokeEvent, browserPageId: unknown) => number | null
): void {
  ipcMain.removeHandler('browser:getPageSiteDisplay')
  ipcMain.removeHandler('browser:zoomPage')
  ipcMain.removeHandler('browser:setPageSiteColorScheme')
  ipcMain.removeHandler('browser:setPageSiteFitWidth')

  ipcMain.handle(
    'browser:getPageSiteDisplay',
    async (event, args: { browserPageId: string }): Promise<BrowserPageSiteDisplay | null> => {
      const guestId = pageGuestId(event, args?.browserPageId)
      return guestId === null ? null : (await loadController()).getPageDisplay(guestId)
    }
  )

  ipcMain.handle(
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
      const guest = direction === 'reset' ? undefined : webContents.fromId(guestId)
      const { measureBrowserPageFitLevel } =
        await import('../../browser/site-settings/display/browser-page-fit-width-script')
      const fitLevel = guest ? await measureBrowserPageFitLevel(guest) : null
      return (await loadController()).zoomPage(guestId, direction, fitLevel)
    }
  )

  ipcMain.handle(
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

  ipcMain.handle(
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

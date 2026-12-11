import { ipcRenderer } from 'electron'
import type {
  BrowserPageSiteDisplay,
  BrowserSiteColorScheme
} from '../../../shared/browser/site-settings/browser-site-display'
import type { BrowserPageZoomDirection } from '../../../shared/browser/site-settings/browser-page-zoom'
import type { PreloadApi } from '../../api-types'

/** Site zoom, appearance, and fit-width for a browser page. */
export const browserSiteDisplayApi = {
  getPageSiteDisplay: (args: { browserPageId: string }): Promise<BrowserPageSiteDisplay | null> =>
    ipcRenderer.invoke('browser:getPageSiteDisplay', args),
  zoomPage: (args: {
    browserPageId: string
    direction: BrowserPageZoomDirection
  }): Promise<BrowserPageSiteDisplay | null> => ipcRenderer.invoke('browser:zoomPage', args),
  setPageSiteColorScheme: (args: {
    browserPageId: string
    colorScheme: BrowserSiteColorScheme | null
  }): Promise<BrowserPageSiteDisplay | null> =>
    ipcRenderer.invoke('browser:setPageSiteColorScheme', args),
  setPageSiteFitWidth: (args: {
    browserPageId: string
    fitWidth: boolean
  }): Promise<BrowserPageSiteDisplay | null> =>
    ipcRenderer.invoke('browser:setPageSiteFitWidth', args)
} satisfies Partial<PreloadApi['browser']>

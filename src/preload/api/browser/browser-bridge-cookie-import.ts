import { ipcRenderer } from 'electron'
import type {
  BrowserClientHostCookieImportArgs,
  BrowserProfileCookieImportArgs
} from '../../../shared/browser/workspaces/browser-workspace-types'
import type {
  BrowserCookieRefreshOptions,
  BrowserCookieRefreshTarget
} from '../../../shared/browser/cookies/browser-cookie-refresh'
import type { PreloadApi } from '../../api-types'

/** Importing this desktop's browser cookies into a profile, an SSH host's jar or a paired page's jar. */
export const browserCookieImportApi = {
  sessionImportFromBrowser: (
    args: BrowserProfileCookieImportArgs & {
      browserFamily: string
      browserProfile?: string
      sites?: string[]
    }
  ) => ipcRenderer.invoke('browser:session:importFromBrowser', args),
  sessionListSourceSites: (args: { browserFamily: string; browserProfile?: string }) =>
    ipcRenderer.invoke('browser:session:listSourceSites', args),
  sessionCookieRefreshSource: (target: BrowserCookieRefreshTarget) =>
    ipcRenderer.invoke('browser:session:cookieRefreshSource', target),
  sessionRefreshCookies: (target: BrowserCookieRefreshTarget & BrowserCookieRefreshOptions) =>
    ipcRenderer.invoke('browser:session:refreshCookies', target),
  sessionImportFromBrowserForClientHost: (
    args: BrowserClientHostCookieImportArgs & {
      browserFamily: string
      browserProfile?: string
      sites?: string[]
    }
  ) => ipcRenderer.invoke('browser:session:importFromBrowserForClientHost', args)
} satisfies Partial<PreloadApi['browser']>

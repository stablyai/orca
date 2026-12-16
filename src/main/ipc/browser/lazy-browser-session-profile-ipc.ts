import { ipcMain } from 'electron'
import { browserSessionRegistry } from '../../browser/sessions/profiles/browser-session-registry'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

const BROWSER_SESSION_PROFILE_IPC_CHANNELS = [
  'browser:session:createProfile',
  'browser:session:ensureManagedProfile',
  'browser:identity:get',
  'browser:identity:set',
  'browser:session:deleteProfile',
  'browser:session:importCookies',
  'browser:session:resolvePartition',
  'browser:sitePermissions:list',
  'browser:sitePermissions:set',
  'browser:session:googleCookieClearTarget',
  'browser:session:clearGoogleCookies',
  'browser:session:importFromBrowserForClientHost',
  'browser:session:importCookiesForClientHost',
  'browser:session:clientRouteImportSources',
  'browser:session:clearCookies',
  'browser:session:clearCookiesForClientHost',
  'browser:session:clearCookiesForSshHost',
  'browser:session:detectBrowsers',
  'browser:session:detectBrowsersForClientHost',
  'browser:session:importFromBrowser',
  'browser:session:listSourceSites',
  'browser:session:cookieRefreshSource',
  'browser:session:refreshCookies',
  'browser:session:importDataFromBrowser'
] as const

export function registerLazyBrowserSessionProfileHandlers(): void {
  ipcMain.removeHandler('browser:session:listProfiles')
  ipcMain.handle('browser:session:listProfiles', (event) =>
    isTrustedBrowserRenderer(event.sender) ? browserSessionRegistry.listProfiles() : []
  )
  for (const channel of BROWSER_SESSION_PROFILE_IPC_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  registerLazyIpcHandleGroup(BROWSER_SESSION_PROFILE_IPC_CHANNELS, async (ipc) => {
    const { registerBrowserSessionProfileHandlers } = await import('./browser-session-profile-ipc')
    registerBrowserSessionProfileHandlers(ipc)
  })
}

import { browserSessionRegistry } from '../../browser/sessions/profiles/browser-session-registry'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'
import { registerLazyIpcHandleGroup, type IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const BROWSER_SESSION_PROFILE_IPC_CHANNELS = [
  'browser:session:createProfile',
  'browser:session:ensureManagedProfile',
  'browser:identity:get',
  'browser:identity:set',
  'browser:session:deleteProfile',
  'browser:session:setDefaultProfile',
  'browser:session:importCookies',
  'browser:session:resolvePartition',
  'browser:sitePermissions:list',
  'browser:sitePermissions:set',
  'browser:session:googleCookieClearTarget',
  'browser:session:clearGoogleCookies',
  'browser:session:importFromBrowserForClientHost',
  'browser:session:importCookiesForClientHost',
  'browser:session:clearCookies',
  'browser:session:clearCookiesForClientHost',
  'browser:session:clearCookiesForSshHost',
  'browser:session:detectBrowsers',
  'browser:session:detectBrowsersForClientHost',
  'browser:session:importFromBrowser',
  'browser:session:listSourceSites',
  'browser:session:cookieRefreshSource',
  'browser:session:refreshCookies',
  'browser:session:chooseImportFolder',
  'browser:session:previewImportFolder',
  'browser:session:previewImportBrowser',
  'browser:session:canOfferPasswordFile',
  'browser:session:chooseImportFile',
  'browser:session:releaseImportSource',
  'browser:session:stopImport',
  'browser:session:importDataFromBrowser'
] as const

export function registerLazyBrowserSessionProfileHandlers(registrar: IpcHandleRegistrar): void {
  registrar.handle('browser:session:listProfiles', async (event) =>
    isTrustedBrowserRenderer(event.sender)
      ? await browserSessionRegistry.listProfilesWithStatus()
      : { profiles: [], complete: false }
  )
  registrar.handle('browser:session:getDefaultProfile', async (event) => {
    if (!isTrustedBrowserRenderer(event.sender)) {
      return null
    }
    await browserSessionRegistry.retryHydrateIfIncomplete()
    return browserSessionRegistry.getDefaultProfileId()
  })
  registerLazyIpcHandleGroup(
    BROWSER_SESSION_PROFILE_IPC_CHANNELS,
    async (ipc) => {
      const { registerBrowserSessionProfileHandlers } =
        await import('./browser-session-profile-ipc')
      registerBrowserSessionProfileHandlers(ipc)
    },
    registrar
  )
}

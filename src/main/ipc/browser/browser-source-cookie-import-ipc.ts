import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { retainLocalGoogleCookieClearTarget } from '../../browser/cookies/browser-google-cookie-clear-target'
import { browserCookieImportFailure } from '../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { parseCookieImportSites } from '../../../shared/browser/cookies/cookie-import-sites'
import type { BrowserCookieImportResult } from '../../../shared/browser/workspaces/browser-workspace-types'
import { browserSessionRegistry } from '../../browser/sessions/profiles/browser-session-registry'
import { browserCookieImportSource } from '../../browser/cookies/route-partition/browser-route-partition-cookie-import'
import { importCookiesIntoSshRoutePartition } from '../../browser/cookies/route-partition/browser-ssh-route-cookie-import'
import type { BrowserCookieSourceSitesResult } from '../../../shared/browser/cookies/browser-cookie-source-sites'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

async function isRegisteredSshTarget(targetId: string): Promise<boolean> {
  const { getSshConnectionStore } = await import('../ssh/ssh')
  return getSshConnectionStore()?.getTarget(targetId) !== undefined
}

/** A page routed through an SSH host names its host, so the import lands in that host's jar. */
function sshRouteTargetId(args: { sshTargetId?: unknown }): string | null {
  return typeof args.sshTargetId === 'string' && args.sshTargetId.length > 0
    ? args.sshTargetId
    : null
}

/** Imports from a browser on this desktop into a profile's jar or an SSH host's jar. */
export function registerBrowserSourceCookieImportHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    for (const channel of [
      'browser:session:listSourceSites',
      'browser:session:importFromBrowser'
    ]) {
      ipcMain.removeHandler(channel)
    }
  }

  // Sites in a source profile for the chosen-sites import; reads host names, never cookie values.
  ipc.handle(
    'browser:session:listSourceSites',
    async (
      event,
      args: { browserFamily?: unknown; browserProfile?: unknown }
    ): Promise<BrowserCookieSourceSitesResult> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return browserCookieImportFailure('notAuthorized')
      }
      if (
        typeof args?.browserFamily !== 'string' ||
        (args.browserProfile !== undefined && typeof args.browserProfile !== 'string')
      ) {
        return browserCookieImportFailure('invalidBrowserProfile')
      }
      const { listCookieImportSourceSitesInWorker } =
        await import('../../browser/cookies/sources/source-sites/browser-cookie-source-sites-client')
      return listCookieImportSourceSitesInWorker({
        browserFamily: args.browserFamily,
        ...(args.browserProfile ? { browserProfile: args.browserProfile } : {})
      })
    }
  )

  ipc.handle(
    'browser:session:importFromBrowser',
    async (
      event,
      args: {
        profileId: string
        browserFamily: string
        browserProfile?: string
        sshTargetId?: unknown
        sites?: unknown
      }
    ): Promise<BrowserCookieImportResult> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return browserCookieImportFailure('notAuthorized')
      }
      const sites = parseCookieImportSites(args.sites)
      if (!sites.ok) {
        return { ok: false, reason: sites.reason }
      }
      const cookieImportOptions = sites.sites ? { sites: sites.sites } : undefined
      const sshTargetId = sshRouteTargetId(args)
      if (sshTargetId) {
        return importCookiesIntoSshRoutePartition({
          sshTargetId,
          browserProfileId: args.profileId,
          targetRegistered: await isRegisteredSshTarget(sshTargetId),
          browserFamily: args.browserFamily,
          browserProfile: args.browserProfile,
          cookieImportOptions
        })
      }
      const profile = browserSessionRegistry.getProfile(args.profileId)
      if (!profile) {
        return browserCookieImportFailure('profileNotFound')
      }
      const source = await browserCookieImportSource({
        browserFamily: args.browserFamily,
        browserProfile: args.browserProfile,
        cookieImportOptions
      })
      if ('reason' in source) {
        return source
      }
      const result = await source.importInto(profile.partition)
      if (result.ok) {
        browserSessionRegistry.updateProfileSource(args.profileId, {
          ...source.badge,
          importedAt: Date.now()
        })
        return retainLocalGoogleCookieClearTarget(result, profile, args.profileId)
      }
      return result
    }
  )
}

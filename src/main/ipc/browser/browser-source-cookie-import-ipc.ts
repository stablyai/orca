import {
  browserCookieRefreshSource,
  refreshBrowserCookies
} from '../../browser/cookies/refresh/browser-cookie-refresh-targets'
import { isBrowserCookieShuttingDown } from '../../browser/cookies/session-restore/browser-cookie-shutdown-signal'
import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { retainLocalGoogleCookieClearTarget } from '../../browser/cookies/browser-google-cookie-clear-target'
import { browserCookieImportFailure } from '../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { parseCookieImportSites } from '../../../shared/browser/cookies/cookie-import-sites'
import type { BrowserCookieImportResult } from '../../../shared/browser/workspaces/browser-workspace-types'
import { browserSessionRegistry } from '../../browser/sessions/profiles/browser-session-registry'
import { readCookieImportPartitionGeneration } from '../../browser/cookies/refresh/browser-cookie-import-record'
import { browserCookieImportSource } from '../../browser/cookies/route-partition/browser-route-partition-cookie-import'
import { importCookiesIntoSshRoutePartition } from '../../browser/cookies/route-partition/browser-ssh-route-cookie-import'
import type { BrowserCookieSourceSitesResult } from '../../../shared/browser/cookies/browser-cookie-source-sites'
import {
  BrowserCookieRefreshOptions,
  type BrowserCookieRefreshSource,
  type BrowserCookieRefreshTarget
} from '../../../shared/browser/cookies/browser-cookie-refresh'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

const optionalString = (v: unknown): string | undefined =>
  typeof v === 'string' && v ? v : undefined

function refreshTarget(args: unknown): BrowserCookieRefreshTarget | null {
  if (!args || typeof args !== 'object' || !('profileId' in args)) {
    return null
  }
  const raw: Record<string, unknown> = { ...args }
  const profileId = optionalString(raw.profileId)
  const validOpt = (v: unknown) => v === undefined || (typeof v === 'string' && v.length > 0)
  if (
    !profileId ||
    !validOpt(raw.sshTargetId) ||
    !validOpt(raw.environmentId) ||
    !validOpt(raw.browserPageId)
  ) {
    return null
  }
  const sshTargetId = optionalString(raw.sshTargetId)
  const environmentId = optionalString(raw.environmentId)
  const browserPageId = optionalString(raw.browserPageId)
  if (!environmentId) {
    return browserPageId ? null : { profileId, ...(sshTargetId ? { sshTargetId } : {}) }
  }
  const { pairingRevision } = raw
  if (
    sshTargetId ||
    !(
      (typeof pairingRevision === 'number' && Number.isSafeInteger(pairingRevision)) ||
      (browserPageId && pairingRevision === null)
    )
  ) {
    return null
  }
  return {
    profileId,
    environmentId,
    pairingRevision,
    ...(browserPageId ? { browserPageId } : {}),
    ...(raw.profile ? { profile: raw.profile } : {})
  }
}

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
      'browser:session:importFromBrowser',
      'browser:session:cookieRefreshSource',
      'browser:session:refreshCookies'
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
          isTargetRegistered: () => isRegisteredSshTarget(sshTargetId),
          browserFamily: args.browserFamily,
          browserProfile: args.browserProfile,
          cookieImportOptions
        })
      }
      const profile = browserSessionRegistry.getProfile(args.profileId)
      if (!profile) {
        return browserCookieImportFailure('profileNotFound')
      }
      const expectedGeneration = readCookieImportPartitionGeneration(profile.partition)
      const source = await browserCookieImportSource({
        browserFamily: args.browserFamily,
        browserProfile: args.browserProfile,
        cookieImportOptions: { ...cookieImportOptions, expectedGeneration }
      })
      if ('reason' in source) {
        return source
      }
      const result = await source.importInto(profile.partition, { expectedGeneration })
      if (result.ok) {
        if (browserSessionRegistry.profileIdForPartition(profile.partition) !== args.profileId) {
          return browserCookieImportFailure('profileNotFound')
        }
        if (
          isBrowserCookieShuttingDown() ||
          readCookieImportPartitionGeneration(profile.partition) !== expectedGeneration
        ) {
          return { ok: false, reason: 'Import was canceled.' }
        }
        return retainLocalGoogleCookieClearTarget(result, profile, args.profileId)
      }
      return result
    }
  )

  ipc.handle(
    'browser:session:cookieRefreshSource',
    async (event, args: unknown): Promise<{ source: BrowserCookieRefreshSource | null } | null> => {
      const target = refreshTarget(args)
      if (!isTrustedBrowserRenderer(event.sender) || !target) {
        return { source: null }
      }
      const source = await browserCookieRefreshSource(target)
      return source === undefined ? null : { source }
    }
  )

  ipc.handle(
    'browser:session:refreshCookies',
    async (event, args: unknown): Promise<BrowserCookieImportResult | null> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return browserCookieImportFailure('notAuthorized')
      }
      const target = refreshTarget(args)
      if (!target) {
        return browserCookieImportFailure('profileNotFound')
      }
      const options = BrowserCookieRefreshOptions.safeParse(args)
      if (!options.success) {
        return browserCookieImportFailure('noRefreshSource')
      }
      return refreshBrowserCookies(target, options.data, isRegisteredSshTarget)
    }
  )
}

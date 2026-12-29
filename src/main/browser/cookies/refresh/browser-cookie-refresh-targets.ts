import { whenBrowserRoutePartitionsReady } from '../../routing/partitions/browser-route-partition-retirement-gate'
import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import type {
  BrowserCookieRefreshSource,
  BrowserCookieRefreshTarget
} from '../../../../shared/browser/cookies/browser-cookie-refresh'
import type { BrowserCookieImportResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import type { CookieRefreshApproval } from '../imports/cookie-import-contracts'
import { readCookieImportRecord } from './browser-cookie-import-record'
import type { CookieImportRecord } from './cookie-import-record-model'

type JarLookup = { partition: string | null } | { notHosted: true }

/** The jar a target names, without binding one; a paired server this desktop doesn't host is `notHosted`. */
async function refreshJar(target: BrowserCookieRefreshTarget): Promise<JarLookup> {
  if (target.environmentId || target.sshTargetId) {
    await whenBrowserRoutePartitionsReady()
  }
  try {
    if (target.environmentId) {
      const { getPairedRuntimeBrowserClientRouteIdentity, nextTabClientRouteIdentity } =
        await import('../../client-hosts/lifecycle/paired-runtime-browser-client-host-state')
      const routeIdentity = target.browserPageId
        ? getPairedRuntimeBrowserClientRouteIdentity(target.environmentId)
        : await nextTabClientRouteIdentity(target.environmentId)
      if (!routeIdentity) {
        return { notHosted: true }
      }
      if (target.browserPageId) {
        const { browserClientPageCookieJar } =
          await import('../../client-pages/lifecycle/browser-client-page-cookie-jars')
        const pageJar = browserClientPageCookieJar(target.environmentId, target.browserPageId)
        return {
          partition: pageJar?.browserProfileId === target.profileId ? pageJar.partition : null
        }
      }
      const { boundRoutePartition } =
        await import('../client-route/browser-client-route-cookie-import')
      return { partition: boundRoutePartition(routeIdentity, target.profileId) }
    }
    if (target.sshTargetId) {
      const { boundLocalSshBrowserPartition } =
        await import('../../routing/local-host-partitions/local-ssh-browser-partition-bindings')
      return { partition: boundLocalSshBrowserPartition(target.sshTargetId, target.profileId) }
    }
    return { partition: browserSessionRegistry.getProfile(target.profileId)?.partition ?? null }
  } catch {
    return { partition: null }
  }
}

function refreshSource(record: CookieImportRecord): BrowserCookieRefreshSource | null {
  const sites = Object.values(record.sites)
  if (sites.length === 0) {
    return null
  }
  const base = Math.max(record.fullImportAt ?? 0, record.lastRefreshedAt ?? 0)
  return {
    ...record.source,
    siteCount: sites.length,
    allSites: record.fullImportAt !== null,
    lastImportAt: sites.reduce((max, s) => (s.importedAt > max ? s.importedAt : max), base),
    lastRefreshedAt: record.lastRefreshedAt ?? null
  }
}

/** Null when the jar has nothing to refresh; undefined when a paired server's jar isn't on this desktop. */
export async function browserCookieRefreshSource(
  target: BrowserCookieRefreshTarget
): Promise<BrowserCookieRefreshSource | null | undefined> {
  const jar = await refreshJar(target)
  if ('notHosted' in jar) {
    return undefined
  }
  const record = jar.partition ? await readCookieImportRecord(jar.partition) : null
  return record ? refreshSource(record) : null
}

/** Re-imports a jar's recorded sites through its import route; null when hosted on the paired server. */
export async function refreshBrowserCookies(
  target: BrowserCookieRefreshTarget,
  includeChanged: boolean,
  isRegisteredSshTarget: (targetId: string) => Promise<boolean>,
  approval?: CookieRefreshApproval
): Promise<BrowserCookieImportResult | null> {
  const jar = await refreshJar(target)
  if ('notHosted' in jar) {
    return target.browserPageId ? browserCookieImportFailure('connectionEnded') : null
  }
  if (approval && approval.partition !== jar.partition) {
    return browserCookieImportFailure('notAuthorized')
  }
  const record = jar.partition && !approval ? await readCookieImportRecord(jar.partition) : null
  const from = approval ?? (record && refreshSource(record))
  if (!jar.partition || !from) {
    return browserCookieImportFailure('noRefreshSource')
  }
  const request = {
    browserFamily: from.browserFamily,
    browserProfile: from.profileDirectory,
    cookieImportOptions: { refresh: { includeChanged, approval } }
  }
  if (target.environmentId) {
    const { importCookiesIntoClientRoutePartition } =
      await import('../client-route/browser-client-route-cookie-import')
    return importCookiesIntoClientRoutePartition({
      environmentId: target.environmentId,
      browserProfileId: target.profileId,
      ...(target.profile ? { profile: target.profile } : {}),
      ...(target.browserPageId ? { browserPageId: target.browserPageId } : {}),
      ...request
    })
  }
  if (target.sshTargetId) {
    const { importCookiesIntoSshRoutePartition } =
      await import('../route-partition/browser-ssh-route-cookie-import')
    return importCookiesIntoSshRoutePartition({
      sshTargetId: target.sshTargetId,
      browserProfileId: target.profileId,
      targetRegistered: await isRegisteredSshTarget(target.sshTargetId),
      ...request
    })
  }
  const { browserCookieImportSource } =
    await import('../route-partition/browser-route-partition-cookie-import')
  const source = await browserCookieImportSource(request)
  if ('reason' in source) {
    return source
  }
  const result = await source.importInto(jar.partition)
  if (result.ok && (result.summary.refresh?.refreshedSites.length ?? 1) > 0) {
    browserSessionRegistry.updateProfileSource(target.profileId, {
      ...source.badge,
      importedAt: Date.now()
    })
  }
  return result.ok ? { ...result, profileId: target.profileId } : result
}

import type { AgentCookieApprovalResult } from '../agent-approval/browser-cookie-agent-approval'
import { whenBrowserRoutePartitionsReady } from '../../routing/partitions/browser-route-partition-retirement-gate'
import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import type {
  BrowserCookieRefreshSource,
  BrowserCookieRefreshTarget
} from '../../../../shared/browser/cookies/browser-cookie-refresh'
import type { BrowserCookieImportResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import {
  readCookieImportRecord,
  readCookieImportPartitionGeneration
} from './browser-cookie-import-record'
import type { CookieImportRecord, CookieImportSourceRecord } from './cookie-import-record-model'

type CheckCookieRefresh = (
  partition: string,
  source: CookieImportSourceRecord,
  sites: string[]
) =>
  | Promise<AgentCookieApprovalResult>
  | ((profileName: string) => Promise<AgentCookieApprovalResult>)

type JarLookup = { partition: string | null } | { notHosted: true }

/** The jar a target names, without binding one; a paired server this desktop doesn't host is `notHosted`. */
async function refreshJar(target: BrowserCookieRefreshTarget): Promise<JarLookup> {
  if (target.environmentId || target.sshTargetId) {
    await whenBrowserRoutePartitionsReady()
  }
  try {
    if (target.environmentId) {
      const { getPairedRuntimeBrowserClientRouteIdentity } =
        await import('../../client-hosts/lifecycle/paired-runtime-browser-client-host-state')
      const routeIdentity = getPairedRuntimeBrowserClientRouteIdentity(target.environmentId)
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
  check?: CheckCookieRefresh
): Promise<BrowserCookieImportResult | null> {
  if (check && (target.environmentId || target.sshTargetId)) {
    return browserCookieImportFailure('notAuthorized')
  }
  const jar = await refreshJar(target)
  if ('notHosted' in jar) {
    return target.browserPageId ? browserCookieImportFailure('connectionEnded') : null
  }
  const generation =
    check && jar.partition ? readCookieImportPartitionGeneration(jar.partition) : undefined
  const record = jar.partition ? await readCookieImportRecord(jar.partition) : null
  if (!jar.partition || !record || !refreshSource(record)) {
    return browserCookieImportFailure('noRefreshSource')
  }
  const sites = check ? Object.keys(record.sites) : undefined
  const approval = sites && (await check?.(jar.partition, record.source, sites))
  if (approval && typeof approval !== 'function' && !approval.approved) {
    return { ok: false, reasonCode: 'notAuthorized', reason: approval.reason }
  }
  const request = {
    browserFamily: record.source.browserFamily,
    browserProfile: record.source.profileDirectory,
    cookieImportOptions: {
      refresh: {
        includeChanged,
        approval:
          sites && generation !== undefined ? { sites: new Set(sites), generation } : undefined
      }
    }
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
  if (
    generation !== undefined &&
    generation !== readCookieImportPartitionGeneration(jar.partition)
  ) {
    return browserCookieImportFailure('noRefreshSource')
  }
  if (typeof approval === 'function') {
    const decision = await approval(source.badge.profileName ?? record.source.profileDirectory)
    if (!decision.approved) {
      return { ok: false, reasonCode: 'notAuthorized', reason: decision.reason }
    }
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

import { verifyClientCookieTarget } from '../client-route/browser-client-cookie-pairing'
import { isBrowserCookieShuttingDown } from '../session-restore/browser-cookie-shutdown-signal'
import { importCookiesIntoSshRoutePartition } from '../route-partition/browser-ssh-route-cookie-import'
import {
  boundRoutePartition,
  importCookiesIntoClientRoutePartition
} from '../client-route/browser-client-route-cookie-import'
import { boundLocalSshBrowserPartition } from '../../routing/local-host-partitions/local-ssh-browser-partition-bindings'
import { browserClientPageCookieJar } from '../../client-pages/lifecycle/browser-client-page-cookie-jars'
import { getPairedRuntimeBrowserClientRouteIdentity } from '../../client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import type {
  BrowserCookieRefreshOptions,
  BrowserCookieRefreshSource,
  BrowserCookieRefreshTarget
} from '../../../../shared/browser/cookies/browser-cookie-refresh'
import type { BrowserCookieImportResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import {
  cookieImportRecordRevision,
  isCookiePartitionClearing,
  readCookieImportPartitionGeneration,
  readCookieImportRecord
} from './browser-cookie-import-record'
import type { CookieImportRecord } from './cookie-import-record-model'

type JarLookup = { partition: string | null } | { notHosted: true }

async function verifyRefreshTarget(target: BrowserCookieRefreshTarget) {
  if (!target.environmentId) {
    return () => true
  }
  const pairing = await verifyClientCookieTarget(
    target.environmentId,
    target.pairingRevision,
    target.browserPageId
  )
  return pairing?.isCurrent
}

/** The jar a target names, without binding one; a paired server this desktop doesn't host is `notHosted`. */
function refreshJar(target: BrowserCookieRefreshTarget): JarLookup {
  try {
    if (target.environmentId) {
      const routeIdentity = getPairedRuntimeBrowserClientRouteIdentity(target.environmentId)
      if (!routeIdentity) {
        return { notHosted: true }
      }
      if (target.browserPageId) {
        const pageJar = browserClientPageCookieJar(target.environmentId, target.browserPageId)
        return {
          partition: pageJar?.browserProfileId === target.profileId ? pageJar.partition : null
        }
      }
      return { partition: boundRoutePartition(routeIdentity, target.profileId) }
    }
    if (target.sshTargetId) {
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
    recordRevision: cookieImportRecordRevision(record),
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
  const isCurrent = await verifyRefreshTarget(target)
  if (!isCurrent?.()) {
    return null
  }
  const jar = refreshJar(target)
  if ('notHosted' in jar) {
    return target.browserPageId ? null : undefined
  }
  const record = jar.partition ? await readCookieImportRecord(jar.partition) : null
  return record && isCurrent() ? refreshSource(record) : null
}

/** Re-imports a jar's recorded sites through its import route; null when hosted on the paired server. */
export async function refreshBrowserCookies(
  target: BrowserCookieRefreshTarget,
  options: BrowserCookieRefreshOptions & { includeChanged?: boolean },
  isRegisteredSshTarget: (targetId: string) => Promise<boolean>,
  captured?: { partition: string; generation: number; approvedRecord?: CookieImportRecord }
): Promise<BrowserCookieImportResult | null> {
  const isCurrent = await verifyRefreshTarget(target)
  if (!isCurrent?.()) {
    return browserCookieImportFailure('serverRepaired')
  }
  const jar = refreshJar(target)
  if ('notHosted' in jar) {
    return target.browserPageId ? browserCookieImportFailure('connectionEnded') : null
  }
  if (!jar.partition || isCookiePartitionClearing(jar.partition)) {
    return browserCookieImportFailure('noRefreshSource')
  }
  const expectedGeneration =
    captured?.generation ?? readCookieImportPartitionGeneration(jar.partition)
  const stillCurrent = (): boolean => {
    const current = refreshJar(target)
    return (
      isCurrent() &&
      'partition' in current &&
      current.partition === jar.partition &&
      !isBrowserCookieShuttingDown() &&
      !isCookiePartitionClearing(jar.partition!) &&
      readCookieImportPartitionGeneration(jar.partition!) === expectedGeneration
    )
  }
  if ((captured && captured.partition !== jar.partition) || !stillCurrent()) {
    return browserCookieImportFailure('noRefreshSource')
  }
  const record = await readCookieImportRecord(jar.partition)
  if (
    !record ||
    cookieImportRecordRevision(record) !== options.recordRevision ||
    (captured?.approvedRecord && captured.approvedRecord !== record) ||
    !refreshSource(record) ||
    !stillCurrent()
  ) {
    return browserCookieImportFailure('noRefreshSource')
  }
  const request = {
    browserFamily: record.source.browserFamily,
    browserProfile: record.source.profileDirectory,
    cookieImportOptions: {
      refresh: {
        record,
        changedSites: options.changedSites,
        includeChanged: options.includeChanged
      },
      expectedGeneration
    }
  }
  if (target.environmentId) {
    return importCookiesIntoClientRoutePartition({
      pairingRevision: target.pairingRevision,
      environmentId: target.environmentId,
      browserProfileId: target.profileId,
      ...(target.profile ? { profile: target.profile } : {}),
      ...(target.browserPageId ? { browserPageId: target.browserPageId } : {}),
      ...request
    })
  }
  if (target.sshTargetId) {
    return importCookiesIntoSshRoutePartition({
      sshTargetId: target.sshTargetId,
      browserProfileId: target.profileId,
      isTargetRegistered: () => isRegisteredSshTarget(target.sshTargetId!),
      expectedGeneration,
      ...request
    })
  }
  const { browserCookieImportSource } =
    await import('../route-partition/browser-route-partition-cookie-import')
  const source = await browserCookieImportSource(request)
  if ('reason' in source) {
    return source
  }
  const result = await source.importInto(jar.partition, { expectedGeneration })
  if (result.ok && !stillCurrent()) {
    return browserCookieImportFailure('noRefreshSource')
  }
  return result.ok ? { ...result, profileId: target.profileId } : result
}

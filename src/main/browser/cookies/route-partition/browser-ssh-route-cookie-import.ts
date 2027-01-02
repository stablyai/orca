import type { BrowserCookieImportResult } from '#shared/browser/workspaces/browser-workspace-types'
import {
  browserCookieImportFailure,
  type BrowserCookieImportFailure
} from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import {
  localSshBrowserTargetRemovalCount,
  preparedLocalSshBrowserPartition
} from '../../routing/local-host-partitions/local-ssh-browser-partitions'
import { bindLocalSshBrowserPartition } from '../../routing/local-host-partitions/local-ssh-browser-partition-bindings'
import { currentBrowserRoutePartitionBindingStore } from '../../routing/partitions/browser-route-partition-binding-runtime'
import { waitForBrowserRoutePartitionRetirement } from '../../routing/partitions/browser-route-partition-retirement-gate'
import { isBrowserRoutePartitionRetainedByAnyOwner } from '../../routing/partitions/browser-route-partition-retention'
import { releaseEvictedBrowserRoutePartitionStorage } from '../../routing/partitions/browser-route-partition-storage-dependencies'
import {
  recordClientRouteCookieImportSource,
  sshCookieImportRoute
} from '../client-route/client-route-cookie-import-source-store'
import type { DetectedBrowser } from '../sources/browser-cookie-source-profiles'
import type { CookieImportOptions } from '../imports/cookie-import-contracts'
import {
  browserCookieImportSource,
  cookieFileImportSource,
  importIntoRoutePartition,
  type RouteCookieImportSource
} from './browser-route-partition-cookie-import'

/** A page routed through an SSH host: its cookies live in that host's jar, not the profile's. */
export type SshRouteCookieImportTarget = {
  sshTargetId: string
  browserProfileId: string
  /** A configured host's jar can be filled from Settings before any of its pages opens. */
  targetRegistered: boolean
}

export function importCookiesIntoSshRoutePartition(
  request: SshRouteCookieImportTarget & {
    browserFamily: string
    browserProfile?: string
    detectedBrowser?: DetectedBrowser
    cookieImportOptions?: CookieImportOptions
  }
): Promise<BrowserCookieImportResult> {
  return importIntoSshRoutePartition(request, async () => browserCookieImportSource(request))
}

export function importCookieFileIntoSshRoutePartition(
  target: SshRouteCookieImportTarget,
  pickFile: () => Promise<string | null>
): Promise<BrowserCookieImportResult> {
  return importIntoSshRoutePartition(target, () => cookieFileImportSource(pickFile))
}

async function importIntoSshRoutePartition(
  target: SshRouteCookieImportTarget,
  resolveSource: () => Promise<RouteCookieImportSource | BrowserCookieImportFailure>
): Promise<BrowserCookieImportResult> {
  if (!browserSessionRegistry.getProfile(target.browserProfileId)) {
    return browserCookieImportFailure('profileNotFound')
  }
  const initialRemovalCount = localSshBrowserTargetRemovalCount(target.sshTargetId)
  const targetRemoved = (): boolean =>
    localSshBrowserTargetRemovalCount(target.sshTargetId) !== initialRemovalCount
  let boundPartition: string | null = null
  const resolvePartition = (): string | null => {
    if (targetRemoved()) {
      return null
    }
    const partition =
      preparedLocalSshBrowserPartition(target.sshTargetId, target.browserProfileId) ??
      (target.targetRegistered
        ? bindLocalSshBrowserPartition(target.sshTargetId, target.browserProfileId)
        : null)
    if (partition !== null) {
      boundPartition = partition
    }
    return partition
  }
  // Refuse before the file picker opens: an unknown host has no jar to fill. Binding waits for a
  // chosen source, since a new binding can evict another jar.
  if (
    !target.targetRegistered &&
    preparedLocalSshBrowserPartition(target.sshTargetId, target.browserProfileId) === null
  ) {
    return browserCookieImportFailure('sshHostDisconnected')
  }
  const clearRemovedPartition = async (partition: string): Promise<BrowserCookieImportFailure> => {
    await waitForBrowserRoutePartitionRetirement(partition)
    // Removal drops the binding, so one that exists now belongs to a newer import or page.
    // `get` throws here: the removed jar's folder stays on disk until the next start.
    if (!currentBrowserRoutePartitionBindingStore().listBindings().has(partition)) {
      await releaseEvictedBrowserRoutePartitionStorage(
        [partition],
        isBrowserRoutePartitionRetainedByAnyOwner
      )
    }
    return browserCookieImportFailure('sshHostDisconnected')
  }
  let imported: Awaited<ReturnType<typeof importIntoRoutePartition>>
  try {
    imported = await importIntoRoutePartition(
      {
        bindPartition: resolvePartition,
        currentPartition: resolvePartition,
        routeChanged: () => browserCookieImportFailure('sshHostDisconnected')
      },
      resolveSource
    )
  } catch (error) {
    if (boundPartition !== null && targetRemoved()) {
      return clearRemovedPartition(boundPartition)
    }
    throw error
  }
  if (boundPartition !== null && targetRemoved()) {
    return clearRemovedPartition(boundPartition)
  }
  if (!imported.ok) {
    return imported
  }
  // Badge the host's jar on this desktop; the profile's own jar and badge are unchanged.
  await recordClientRouteCookieImportSource({
    route: sshCookieImportRoute(target.sshTargetId),
    profileId: target.browserProfileId,
    source: { ...imported.source.badge, importedAt: Date.now() }
  })
  if (boundPartition !== null && targetRemoved()) {
    return clearRemovedPartition(boundPartition)
  }
  return { ...imported.result, profileId: target.browserProfileId }
}

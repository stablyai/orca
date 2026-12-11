import { session } from 'electron'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { restoreBrowserSessionPartitionPolicies } from '../partition-policies/browser-session-partition-policies'

/** Tracks lazy Chromium Session materialization and one-time cookie/proxy readiness per profile. */
export class BrowserSessionMaterializationState {
  private readonly materializedPartitions = new Set<string>()
  private readonly readinessByProfileId = new Map<string, Promise<void>>()
  private deferred = false

  reset(): void {
    this.materializedPartitions.clear()
    this.readinessByProfileId.clear()
    this.deferred = false
  }

  setDeferred(deferred: boolean): void {
    this.deferred = deferred
  }

  markMaterialized(partition: string): void {
    this.materializedPartitions.add(partition)
  }

  forget(profileId: string, partition: string): void {
    this.materializedPartitions.delete(partition)
    this.readinessByProfileId.delete(profileId)
  }

  filterMaterialized(profiles: BrowserSessionProfile[]): BrowserSessionProfile[] {
    if (!this.deferred) {
      return profiles
    }
    return profiles.filter((p) => this.materializedPartitions.has(p.partition))
  }

  ensureMaterialized(profile: BrowserSessionProfile | undefined): void {
    if (!profile || this.materializedPartitions.has(profile.partition)) {
      return
    }
    this.materializedPartitions.add(profile.partition)
    restoreBrowserSessionPartitionPolicies(profile)
  }

  ensureReady(profile: BrowserSessionProfile | undefined): Promise<void> {
    if (!profile) {
      return Promise.resolve()
    }
    this.ensureMaterialized(profile)
    const existing = this.readinessByProfileId.get(profile.id)
    if (existing) {
      return existing
    }
    const ready = (async () => {
      const [{ restoreBrowserSessionCookies }, { awaitBrowserSessionProxies }] = await Promise.all([
        import('../../cookies/session-restore/browser-session-cookie-restore'),
        import('../proxy/browser-session-proxy')
      ])
      const cookiesRestored = withTimeout(restoreBrowserSessionCookies([profile]), 3_000, undefined)
      try {
        await awaitBrowserSessionProxies([profile])
      } catch {
        console.warn('[proxy] Failed to apply network proxy settings to browser session')
      }
      await cookiesRestored
    })()
    this.readinessByProfileId.set(profile.id, ready)
    return ready
  }
}

export async function clearProfileSessionCookieJar(
  profile: BrowserSessionProfile,
  materialization: BrowserSessionMaterializationState
): Promise<void> {
  const { clearBrowserProfileCookieJar } =
    await import('../../cookies/session-restore/browser-session-cookie-clear')
  materialization.markMaterialized(profile.partition)
  await clearBrowserProfileCookieJar(session.fromPartition(profile.partition), profile.id)
}

export async function retireDeletedProfileResources(
  profile: BrowserSessionProfile,
  onProfileDeleted: () => Promise<void> | undefined
): Promise<void> {
  const retirement = await import('./browser-session-profile-retirement')
  await retirement.retireDeletedBrowserSessionProfile(profile, onProfileDeleted)
}

export async function retireFailedProfileCreation(partition: string): Promise<void> {
  const retirement = await import('./browser-session-profile-retirement')
  await retirement.retireFailedBrowserSessionProfile(partition, session.fromPartition(partition))
}

export async function startTrackingCreatedProfileCookies(
  profile: BrowserSessionProfile
): Promise<void> {
  const { trackBrowserSessionCookies } =
    await import('../../cookies/session-restore/browser-session-cookie-restore')
  trackBrowserSessionCookies(profile)
}

export async function runPendingBrowserCookieImport(options: {
  resolveMetadataPath: () => string
  defaultPartition: string
  activeOrcaProfileId: string
}): Promise<void> {
  const { applyPendingBrowserCookieImports } =
    await import('../../cookies/staging/browser-session-cookie-staging')
  applyPendingBrowserCookieImports(options)
}

export async function clearPendingBrowserCookieImportForPartition(options: {
  resolveMetadataPath: () => string
  defaultPartition: string
  partition: string
}): Promise<void> {
  const { clearPendingBrowserCookieImport } =
    await import('../../cookies/staging/browser-session-cookie-staging')
  clearPendingBrowserCookieImport(options)
}

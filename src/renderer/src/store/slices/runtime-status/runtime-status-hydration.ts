import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { observeSettingsPublication } from '../settings/settings-owner-hydration-publication'
import type { AppStoreGet } from '../../types'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'

/** Matches the renderer's other catalog-style cache TTLs (checks, work items, Jira). */
export const RUNTIME_CATALOG_STALE_MS = 60_000

let lastCatalogListedAt = 0

/** Status coverage cannot detect other clients’ catalog edits; periodically reread even complete coverage. */
export function isRuntimeCatalogListingStale(): boolean {
  return Date.now() - lastCatalogListedAt > RUNTIME_CATALOG_STALE_MS
}

// Web forgets a refused pairing. Return null to keep open editors until a confirmed removal.
export function listRuntimeEnvironmentsForDisplay(
  get: AppStoreGet
): Promise<PublicKnownRuntimeEnvironment[] | null> {
  const listed = window.api.runtimeEnvironments.list()
  const current = get().runtimeEnvironments
  if (!isPairedWebClientWindow() || current.length !== 1) {
    return listed
  }
  return listed.then(async (environments) => {
    if (environments.length > 0) {
      return environments
    }
    const [snapshot] = await window.api.runtimeEnvironments.getStatusSnapshots()
    if (!revisionsMatch(get().runtimeEnvironments, environmentRevisions(current))) {
      return null
    }
    const [server] = current
    if (
      snapshot?.verification === 'blocked' &&
      snapshot.blockedReason === 'access-revoked' &&
      !snapshot.retired &&
      snapshot.environmentId === server.id &&
      snapshot.pairingRevision === (server.pairingRevision ?? server.createdAt)
    ) {
      get().applyRuntimeHostStatusSnapshot(snapshot)
      return null
    }
    return environments
  })
}

export async function isForgottenWebEnvironment(
  get: AppStoreGet,
  server: PublicKnownRuntimeEnvironment
): Promise<boolean> {
  const target = environmentRevisions([server])
  return (
    isPairedWebClientWindow() &&
    revisionsMatch(get().runtimeEnvironments, target) &&
    (await listRuntimeEnvironmentsForDisplay(get).catch(() => undefined)) === null &&
    revisionsMatch(get().runtimeEnvironments, target)
  )
}

// Remove can fail because Web already forgot the server. Only clear the exact row the user confirmed.
export async function clearForgottenWebEnvironment(
  get: AppStoreGet,
  server: PublicKnownRuntimeEnvironment,
  clearDefault = false
): Promise<boolean> {
  // Don't preempt a preference save that started during the confirmation read.
  const unchanged = clearDefault && observeSettingsPublication()
  if (!(await isForgottenWebEnvironment(get, server)) || (unchanged && !unchanged())) {
    return false
  }
  const target = environmentRevisions([server])
  const stillCurrent = (): boolean => revisionsMatch(get().runtimeEnvironments, target)
  // A same-ID replacement can arrive before either write.
  if (!stillCurrent()) {
    return false
  }
  return get().removeForgottenWebEnvironment(server.id, clearDefault, () => {
    if (!stillCurrent()) {
      return false
    }
    get().setRuntimeEnvironments([])
    return true
  })
}

type RuntimeStatusHydrationDependencies = {
  listEnvironments: () => Promise<PublicKnownRuntimeEnvironment[] | null>
  getCurrentEnvironments: () => readonly PublicKnownRuntimeEnvironment[]
  publishEnvironments: (environments: readonly PublicKnownRuntimeEnvironment[]) => void
  refreshEnvironmentStatus: (environmentId: string) => Promise<boolean>
  markCatalogSettled: () => void
}

/** Listed hosts that no probe has recorded a status for. */
function runtimeEnvironmentsWithoutStatus(
  environments: readonly PublicKnownRuntimeEnvironment[],
  statuses: ReadonlyMap<string, unknown>
): PublicKnownRuntimeEnvironment[] {
  return environments.filter(({ id }) => !statuses.has(id))
}

/** Every known host has a recorded status entry, and no entry survives for a host that is gone. */
export function hasCompleteRuntimeStatusCoverage(
  environments: readonly PublicKnownRuntimeEnvironment[],
  statuses: ReadonlyMap<string, unknown>
): boolean {
  return (
    new Set(environments.map(({ id }) => id)).size === statuses.size &&
    runtimeEnvironmentsWithoutStatus(environments, statuses).length === 0
  )
}

/**
 * Probes listed hosts without a status, e.g. one `orca environment add` just saved (#55586). Each
 * pairing is asked once, so hosts whose probe records nothing (manually disconnected) or is still
 * in flight are not re-asked on every catalog event.
 */
export function createUnprobedRuntimeStatusProbe({
  getCurrentEnvironments,
  getStatuses,
  refreshEnvironmentStatus
}: {
  getCurrentEnvironments: () => readonly PublicKnownRuntimeEnvironment[]
  getStatuses: () => ReadonlyMap<string, unknown>
  refreshEnvironmentStatus: (environmentId: string) => Promise<boolean>
}): () => void {
  let asked = new Set<string>()
  return () => {
    const next = new Set<string>()
    for (const environment of runtimeEnvironmentsWithoutStatus(
      getCurrentEnvironments(),
      getStatuses()
    )) {
      const key = `${environment.id}:${environment.pairingRevision ?? environment.createdAt}`
      next.add(key)
      if (!asked.has(key)) {
        void refreshEnvironmentStatus(environment.id)
      }
    }
    // Hosts that gained a status, were removed or re-paired drop out, so a later loss asks again.
    asked = next
  }
}

function environmentRevisions(
  environments: readonly PublicKnownRuntimeEnvironment[]
): ReadonlyMap<string, number> {
  return new Map(
    environments.map((environment) => [
      environment.id,
      environment.pairingRevision ?? environment.createdAt
    ])
  )
}

function revisionsMatch(
  environments: readonly PublicKnownRuntimeEnvironment[],
  expected: ReadonlyMap<string, number>
): boolean {
  const current = environmentRevisions(environments)
  if (current.size !== expected.size) {
    return false
  }
  for (const [environmentId, revision] of current) {
    if (expected.get(environmentId) !== revision) {
      return false
    }
  }
  return true
}

export function createRuntimeStatusHydration({
  listEnvironments,
  getCurrentEnvironments,
  publishEnvironments,
  refreshEnvironmentStatus,
  markCatalogSettled
}: RuntimeStatusHydrationDependencies): () => Promise<void> {
  let inFlight: Promise<void> | null = null
  let expectedRevisions: ReadonlyMap<string, number> | null = null
  let rerunRequested = false

  return () => {
    if (inFlight) {
      if (expectedRevisions && !revisionsMatch(getCurrentEnvironments(), expectedRevisions)) {
        rerunRequested = true
      }
      return inFlight
    }
    const hydration = (async (): Promise<void> => {
      // Catalog changes queue a current-catalog pass without duplicating stable overlaps.
      do {
        rerunRequested = false
        const revisionsAtListStart = environmentRevisions(getCurrentEnvironments())
        expectedRevisions = revisionsAtListStart
        let environments: PublicKnownRuntimeEnvironment[] | null
        try {
          environments = await listEnvironments()
        } catch (err) {
          console.error('Failed to list runtime environments for status hydration:', err)
          markCatalogSettled()
          return
        }
        lastCatalogListedAt = Date.now()
        if (!revisionsMatch(getCurrentEnvironments(), revisionsAtListStart)) {
          rerunRequested = true
          continue
        }
        if (environments === null) {
          markCatalogSettled()
          return
        }
        expectedRevisions = environmentRevisions(environments)
        publishEnvironments(environments)
        await Promise.allSettled(
          environments.map((environment) => refreshEnvironmentStatus(environment.id))
        )
      } while (
        rerunRequested ||
        (expectedRevisions && !revisionsMatch(getCurrentEnvironments(), expectedRevisions))
      )
    })()
    inFlight = hydration.finally(() => {
      inFlight = null
      expectedRevisions = null
      rerunRequested = false
    })
    return inFlight
  }
}

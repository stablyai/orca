import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'

/** Matches the renderer's other catalog-style cache TTLs (checks, work items, Jira). */
export const RUNTIME_CATALOG_STALE_MS = 60_000

let lastCatalogListedAt = 0

/** Status coverage cannot detect other clients’ catalog edits; periodically reread even complete coverage. */
export function isRuntimeCatalogListingStale(): boolean {
  return Date.now() - lastCatalogListedAt > RUNTIME_CATALOG_STALE_MS
}

type RuntimeStatusHydrationDependencies = {
  listEnvironments: () => Promise<PublicKnownRuntimeEnvironment[]>
  getCurrentEnvironments: () => readonly PublicKnownRuntimeEnvironment[]
  /** False when the catalog rejected the list as older than one it already published. */
  publishEnvironments: (environments: readonly PublicKnownRuntimeEnvironment[]) => boolean
  refreshEnvironmentStatus: (environmentId: string) => Promise<boolean>
  markCatalogSettled: () => void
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
        let environments: PublicKnownRuntimeEnvironment[]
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
        // A rejected list is older than the published catalog and may hold rows it dropped (the
        // catalog can empty, refill and empty again while this read is out, so equal revisions
        // prove nothing). Refresh only rows the catalog admitted.
        const selected = publishEnvironments(environments) ? environments : getCurrentEnvironments()
        expectedRevisions = environmentRevisions(selected)
        await Promise.allSettled(
          selected.map((environment) => refreshEnvironmentStatus(environment.id))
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

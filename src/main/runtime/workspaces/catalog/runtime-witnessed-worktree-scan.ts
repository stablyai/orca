import type { Repo } from '../../../../shared/repository/repo-types'
import { normalizeExternalWorktreeInboxPath } from '../../../../shared/worktree/visibility/external-worktree-inbox'
import { scanUntilNotOvertaken } from '../../../ipc/worktrees/listing/overtaken-scan-rerun'
import type { NativeLocalWorktreeMetadataScanExpectation } from '../../../persistence/tracking-repos/local-worktree-metadata-scan-expectation'
import {
  getLocalWorktreeScanGeneration,
  isLocalWorktreeScanGenerationCurrent
} from '../../../workspaces/catalog/local-worktree-scan-generation'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import type { Store } from '../../../persistence/loading-store/store'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeWorktreeScanResult } from './repo-worktree-resolution-scan'
import {
  claimRuntimeLineagePrune,
  observationForRuntimeResult
} from './runtime-worktree-catalog-read'
import { isCurrentWorktreeCatalogObservation } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { claimWorktreeCatalogHygiene } from '../../../ipc/worktrees/listing/worktree-catalog-observation-hygiene'

export type WitnessedRuntimeWorktreeScan = RuntimeWorktreeScanResult & {
  /** A concurrent worktree change made these scan rows stale. */
  superseded: boolean
  scanGeneration: number
  metadataPruneExpectation: NativeLocalWorktreeMetadataScanExpectation | undefined
  /** Lineage prunes once per observation; null when another read of these rows already did. */
  lineagePrune: { scanGeneration: number } | null
  /** Owner authority for these rows, rechecked after awaits before destructive work. */
  authorityCurrent: () => boolean
}

/** Refuse destructive pruning on unresolved routes or WSL, whose Linux paths v1 cannot equate with stored UNC aliases. */
function captureLocalMetadataPruneExpectation(
  store: RuntimeStore,
  repo: Repo
): NativeLocalWorktreeMetadataScanExpectation | undefined {
  if (typeof store.captureNativeLocalWorktreeMetadataScanExpectation !== 'function') {
    return undefined
  }
  try {
    if (getLocalProjectWorktreeGitOptions(store as unknown as Store, repo).wslDistro) {
      return undefined
    }
  } catch {
    return undefined
  }
  return store.captureNativeLocalWorktreeMetadataScanExpectation(repo)
}

// Desktop and headless invalidators share this generation and clear the runtime scan cache, so retries list afresh.
async function scanRuntimeWorktreesWithMutationWitness(
  maintenanceStore: RuntimeStore | undefined,
  repo: Repo,
  scanRepo: (repo: Repo) => Promise<RuntimeWorktreeScanResult>,
  ambiguousImportKeys?: Set<string>
): Promise<WitnessedRuntimeWorktreeScan> {
  // Capture before listing can mutate metadata synchronously; pruning revalidates the original rows.
  let scanGeneration = getLocalWorktreeScanGeneration(repo.id)
  let metadataPruneExpectation: NativeLocalWorktreeMetadataScanExpectation | undefined
  let lineagePrune: { scanGeneration: number } | null = null
  let authorityCurrent = (): boolean => true
  let scan: RuntimeWorktreeScanResult
  try {
    scan = await scanRepo(repo)
  } catch {
    scan = { ok: false, worktrees: [] }
  }
  const observation = observationForRuntimeResult(scan)
  if (observation) {
    // Shared observations carry their own pre-scan witness; older rows never get today's expectations.
    scanGeneration = observation.generation
    authorityCurrent = () => isCurrentWorktreeCatalogObservation(observation)
    if (
      maintenanceStore &&
      isLocalWorktreeScanGenerationCurrent(repo.id, scanGeneration) &&
      authorityCurrent()
    ) {
      metadataPruneExpectation = claimWorktreeCatalogHygiene(observation)?.expectation
      lineagePrune = claimRuntimeLineagePrune(scan)
    }
  } else if (maintenanceStore) {
    // Only injected scanners land here: production `ok` rows always carry an owner observation.
    metadataPruneExpectation = captureLocalMetadataPruneExpectation(maintenanceStore, repo)
    lineagePrune = { scanGeneration }
  }
  const superseded =
    scan.ok &&
    (!isLocalWorktreeScanGenerationCurrent(repo.id, scanGeneration) || !authorityCurrent())
  if (ambiguousImportKeys && scan.ok && !superseded && observation?.outcome.kind === 'rows') {
    // Neither folder-upgrade folding nor a creation hold frees a registration's import key.
    const seen = new Set<string>()
    ambiguousImportKeys.clear()
    for (const { path } of observation.unfoldedRegistrations ?? observation.outcome.worktrees) {
      const key = normalizeExternalWorktreeInboxPath(path)
      if (seen.has(key)) {
        ambiguousImportKeys.add(key)
      }
      seen.add(key)
    }
  }
  return {
    ...scan,
    superseded,
    scanGeneration,
    metadataPruneExpectation,
    lineagePrune,
    authorityCurrent
  }
}

/** Rerun overtaken scans within the shared retry bound. */
export function scanRuntimeWorktreesUntilNotOvertaken(
  maintenanceStore: RuntimeStore | undefined,
  repo: Repo,
  scanRepo: (repo: Repo) => Promise<RuntimeWorktreeScanResult>,
  ambiguousImportKeys?: Set<string>
): Promise<WitnessedRuntimeWorktreeScan> {
  return scanUntilNotOvertaken(
    repo.id,
    () =>
      scanRuntimeWorktreesWithMutationWitness(
        maintenanceStore,
        repo,
        scanRepo,
        ambiguousImportKeys
      ),
    () => true
  )
}

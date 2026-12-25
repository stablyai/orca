import type { Repo } from '../../../../shared/repository/repo-types'
import { scanUntilNotOvertaken } from '../../../workspaces/catalog/overtaken-scan-rerun'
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
import type { DetectedWorktreeListResult } from '../../../../shared/worktree/types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { listRegisteredWorktreeGraph } from '../../../workspaces/catalog/worktree-catalog-scan-availability'
import { isWslMovedGitProject } from '../../../workspaces/catalog/wsl-moved-project-worktrees'
import {
  snapshotPendingWorktreeRemovals,
  withUnregisteredRemovalCheckouts
} from '../../../workspaces/removal/worktree-removal-listing'
import { mergeWorktree } from '../../../workspaces/catalog/worktree-metadata-merge'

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
  store: RuntimeStore,
  repo: Repo,
  scanRepo: (repo: Repo) => Promise<RuntimeWorktreeScanResult>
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
    const claim =
      isLocalWorktreeScanGenerationCurrent(repo.id, scanGeneration) && authorityCurrent()
        ? claimWorktreeCatalogHygiene(observation)
        : null
    metadataPruneExpectation = claim?.expectation
    lineagePrune = claimRuntimeLineagePrune(scan)
  } else {
    // Only injected scanners land here: production `ok` rows always carry an owner observation.
    metadataPruneExpectation = captureLocalMetadataPruneExpectation(store, repo)
    lineagePrune = { scanGeneration }
  }
  return {
    ...scan,
    // Failed scans are already non-authoritative.
    superseded:
      scan.ok &&
      (!isLocalWorktreeScanGenerationCurrent(repo.id, scanGeneration) || !authorityCurrent()),
    scanGeneration,
    metadataPruneExpectation,
    lineagePrune,
    authorityCurrent
  }
}

/** Rerun overtaken scans within the shared retry bound. */
export function scanRuntimeWorktreesUntilNotOvertaken(
  store: RuntimeStore,
  repo: Repo,
  scanRepo: (repo: Repo) => Promise<RuntimeWorktreeScanResult>
): Promise<WitnessedRuntimeWorktreeScan> {
  return scanUntilNotOvertaken(
    repo.id,
    () => scanRuntimeWorktreesWithMutationWitness(store, repo, scanRepo),
    () => true
  )
}

/** Uncached inventory for VM deletion; never hide in-flight or leftover checkouts. */
export async function verifyRuntimeWorktreeInventory(
  store: RuntimeStore,
  repo: Repo
): Promise<DetectedWorktreeListResult> {
  const unavailable = new Error('Could not verify the current local Git worktree inventory.')
  const canVerify = () => {
    const repos = store.getRepos()
    return (
      repos.length === 1 &&
      repos[0].id === repo.id &&
      repos[0].path === repo.path &&
      getRepoExecutionHostId(repos[0]) === LOCAL_EXECUTION_HOST_ID &&
      ![...snapshotPendingWorktreeRemovals().values()].some((record) => record.repoId === repo.id)
    )
  }
  if (isFolderRepo(repo) || isWslMovedGitProject(repo) || !canVerify()) {
    throw unavailable
  }
  const { worktrees, superseded } = await scanUntilNotOvertaken(
    repo.id,
    async () => {
      const generation = getLocalWorktreeScanGeneration(repo.id)
      const gitWorktrees = await listRegisteredWorktreeGraph(
        repo.path,
        { includeCreatePreparations: true },
        true
      )
      if (gitWorktrees.length === 0) {
        throw unavailable
      }
      return {
        worktrees: await withUnregisteredRemovalCheckouts(repo.id, gitWorktrees),
        superseded: !isLocalWorktreeScanGenerationCurrent(repo.id, generation)
      }
    },
    canVerify
  )
  if (superseded || !canVerify()) {
    throw unavailable
  }
  return {
    repoId: repo.id,
    repoKind: 'git',
    authoritative: true,
    verifiedNow: true,
    source: 'git',
    worktrees: worktrees.map((worktree) => ({
      ...mergeWorktree(repo.id, worktree, undefined, repo.displayName),
      ownership: 'unknown-legacy',
      selectedCheckout: false,
      visible: true
    }))
  }
}

import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { Store } from '../../../persistence/loading-store/store'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { withRepositoryGitCause } from '../../../git/repository-git-cause'
import { listRepoWorktreesForDetectedScan } from '../../../workspaces/catalog/repo-worktrees'
import { isRepoFolderAbsent, RepoFolderMissingError } from './repo-folder-missing'
import {
  getRegisteredWorktreeRootsRevision,
  registerWorktreeRootsForRepo
} from '../removal/registered-worktree-roots-cache'
import type { NativeLocalWorktreeMetadataScanExpectation } from '../../../persistence/tracking-repos/missing-local-worktree-metadata-pruning'
import {
  bumpLocalWorktreeScanGeneration,
  getLocalWorktreeScanGeneration,
  isLocalWorktreeScanGenerationCurrent
} from '../../../workspaces/catalog/local-worktree-scan-generation'
import { pruneLineageForMissingRepoWorktrees } from '../../../workspaces/catalog/worktree-lineage-pruning'
import { requireLocalWorktreeMetadataPrune } from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'
import { pruneMetadataMissingFromAuthoritativeLocalScan } from './authoritative-local-worktree-metadata-pruning'
import {
  assertWslUncPathRunning,
  wslDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  invalidateWorktreeCatalogForRepo,
  isCurrentWorktreeCatalogObservation,
  peekWorktreeCatalog,
  readWorktreeCatalog
} from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import {
  adaptiveWorktreeScanTtlMs,
  MAX_ADAPTIVE_DESKTOP_SCAN_TTL_MS,
  resolveWorktreeScanRuntime
} from '../../../runtime/workspaces/catalog/runtime-worktree-scan-cache'
import { createLocalAdminFingerprintVerifier } from '../../../runtime/workspaces/catalog/repo-worktree-admin-fingerprint'
import {
  claimWorktreeCatalogHygiene,
  needsWorktreeCatalogHygieneClaim,
  worktreeCatalogHygienePlan
} from './worktree-catalog-observation-hygiene'

// The sidebar accepts an observation this long after its scan finished; fresher demand refreshes the shared owner.
export const DETECTED_WORKTREE_SCAN_CACHE_TTL_MS = 5_000

export type DetectedWorktreeSideEffectToken = Readonly<{
  generation: number
  authorizedRootsRevision: number
  wslDistro?: string
  /** Owner authority for the observation, rechecked after every await before destructive work. */
  authorityCurrent?: () => boolean
}>

export type DetectedWorktreeMetadataPrune = Readonly<{
  expectation: NativeLocalWorktreeMetadataScanExpectation
}>

export type DetectedWorktreeScanResult = {
  gitWorktrees: GitWorktreeInfo[]
  fresh: boolean
  /** Mutation overtook this scan; publishing its missing rows as authoritative would falsely delete new worktrees. */
  superseded: boolean
  generation: number
  sideEffectToken?: DetectedWorktreeSideEffectToken
  /** Owns the next store-hygiene pass; absent preserves eager behavior for non-local scans. */
  hygieneDue?: boolean
  metadataPrune?: DetectedWorktreeMetadataPrune
  /** Owner authority for these rows, independent of who owns side effects; absent for non-owner listings. */
  authorityCurrent?: () => boolean
}

export function invalidateDetectedWorktreeScanCache(repoId: string): void {
  bumpLocalWorktreeScanGeneration(repoId)
  requireLocalWorktreeMetadataPrune(repoId)
  invalidateWorktreeCatalogForRepo(repoId)
}

export async function listDetectedGitWorktrees(
  store: Store,
  repo: Repo
): Promise<DetectedWorktreeScanResult> {
  const localWorktreeGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID || isFolderRepo(repo)) {
    const generation = getLocalWorktreeScanGeneration(repo.id)
    return {
      gitWorktrees: await listRepoWorktreesForDetectedScan(repo, localWorktreeGitOptions),
      fresh: true,
      superseded: false,
      generation
    }
  }
  // Git options, runtime key and hygiene all come from one admitted route snapshot.
  const runtimeKey = resolveWorktreeScanRuntime(store, repo).runtimeKey
  // A stopped distro fails as unavailable (rows are retained) instead of booting it (E9); host scans keep their ticks.
  if (wslDistroForPath(repo.path, localWorktreeGitOptions.wslDistro)) {
    await assertWslUncPathRunning(repo.path, localWorktreeGitOptions.wslDistro)
    if (
      resolveWorktreeScanRuntime(store, repo).runtimeKey !== runtimeKey ||
      getLocalProjectWorktreeGitOptions(store, repo).wslDistro !== localWorktreeGitOptions.wslDistro
    ) {
      // The route changed during admission; the bounded overtaken rescan admits the new one.
      return {
        gitWorktrees: [],
        fresh: false,
        superseded: true,
        generation: getLocalWorktreeScanGeneration(repo.id)
      }
    }
  }
  // WSL execution cannot be described by local admin reads; elsewhere unchanged repos skip `git worktree list`.
  const verifier = localWorktreeGitOptions.wslDistro
    ? undefined
    : createLocalAdminFingerprintVerifier(repo)
  const known = peekWorktreeCatalog(repo, runtimeKey)
  // Preserve last known observation metrics across invalidations so giant repos keep their adaptive TTL.
  const maxAgeMs = adaptiveWorktreeScanTtlMs(
    DETECTED_WORKTREE_SCAN_CACHE_TTL_MS,
    known?.observation,
    MAX_ADAPTIVE_DESKTOP_SCAN_TTL_MS
  )
  const { observation, superseded } = await readWorktreeCatalog(
    repo,
    runtimeKey,
    {
      kind: 'desktop',
      maxAgeMs,
      ...(verifier ? { verifier } : {}),
      needsHygieneClaim: needsWorktreeCatalogHygieneClaim(repo)
    },
    {
      scan: async () => {
        // Why: WSL/UNC stat can report a false ENOENT, so those routes keep their own checks.
        const checksFolder = !wslDistroForPath(repo.path, localWorktreeGitOptions.wslDistro)
        // Why failed: a vanished folder is usually an unmounted volume, so rows must not be pruned or hidden.
        // Checked before Git too, so a volume that mounts mid-scan cannot turn an absent folder into an empty list.
        if (checksFolder && (await isRepoFolderAbsent(repo.path))) {
          return { kind: 'failed', error: new RepoFolderMissingError(repo.path) }
        }
        const worktrees = await withRepositoryGitCause(
          repo.path,
          localWorktreeGitOptions,
          { family: 'catalog', reason: 'desktop-catalog', cache: 'refresh' },
          () => listRepoWorktreesForDetectedScan(repo, localWorktreeGitOptions)
        )
        if (worktrees.length > 0) {
          return { kind: 'rows', worktrees }
        }
        // A folder that vanished during the scan is the same failure.
        return checksFolder && (await isRepoFolderAbsent(repo.path))
          ? { kind: 'failed', error: new RepoFolderMissingError(repo.path) }
          : { kind: 'true-empty' }
      },
      ...worktreeCatalogHygienePlan(store, repo, localWorktreeGitOptions, true)
    }
  )
  if (!observation) {
    return {
      gitWorktrees: [],
      fresh: false,
      superseded: true,
      generation: getLocalWorktreeScanGeneration(repo.id)
    }
  }
  if (observation.outcome.kind === 'failed') {
    // A failed scan must reject: an authoritative empty list would prune live worktrees.
    throw observation.outcome.error
  }
  const gitWorktrees = observation.outcome.kind === 'rows' ? observation.outcome.worktrees : []
  const generationCurrent = isLocalWorktreeScanGenerationCurrent(repo.id, observation.generation)
  // Side effects belong to the first reader of a still-current observation, whoever started its scan.
  const claim =
    !superseded && generationCurrent && isCurrentWorktreeCatalogObservation(observation)
      ? claimWorktreeCatalogHygiene(observation)
      : null
  const authorityCurrent = (): boolean => isCurrentWorktreeCatalogObservation(observation)
  return {
    gitWorktrees,
    authorityCurrent,
    fresh: claim !== null,
    superseded: superseded || !generationCurrent,
    generation: observation.generation,
    ...(claim
      ? {
          sideEffectToken: {
            generation: claim.generation,
            authorizedRootsRevision: claim.authorizedRootsRevision,
            ...localWorktreeGitOptions,
            authorityCurrent
          },
          hygieneDue: claim.hygieneDue,
          ...(claim.expectation ? { metadataPrune: { expectation: claim.expectation } } : {})
        }
      : {})
  }
}

export async function applyFreshDetectedWorktreeScanSideEffects(
  store: Store,
  repo: Repo,
  gitWorktrees: GitWorktreeInfo[],
  metadataPrune?: DetectedWorktreeMetadataPrune,
  options: {
    isCurrent?: () => boolean
    sideEffectToken?: DetectedWorktreeSideEffectToken
    signal?: AbortSignal
    /** Non-local callers have no hygiene cadence and keep eager behavior. */
    hygieneDue?: boolean
  } = {}
): Promise<boolean> {
  const { isCurrent = () => true, sideEffectToken, signal, hygieneDue = true } = options
  const generationCurrent = () =>
    sideEffectToken === undefined ||
    (isLocalWorktreeScanGenerationCurrent(repo.id, sideEffectToken.generation) &&
      (sideEffectToken.authorityCurrent?.() ?? true))
  if (!generationCurrent() || !isCurrent()) {
    return false
  }
  let preservedMetadataCandidateIds: ReadonlySet<string> | undefined
  if (metadataPrune) {
    if (!sideEffectToken) {
      return false
    }
    const pruneResult = await pruneMetadataMissingFromAuthoritativeLocalScan({
      store,
      repo,
      gitWorktrees,
      scan: metadataPrune.expectation,
      scanGeneration: sideEffectToken.generation,
      // The helper rechecks after its path probes, right before deleting.
      isCallerCurrent: () => isCurrent() && (sideEffectToken.authorityCurrent?.() ?? true),
      signal
    })
    if (!pruneResult.scanGenerationCurrent || !generationCurrent() || !isCurrent()) {
      return false
    }
    preservedMetadataCandidateIds = pruneResult.preservedMetadataCandidateIds
  }
  if (!generationCurrent() || !isCurrent()) {
    return false
  }

  if (
    sideEffectToken &&
    getRegisteredWorktreeRootsRevision(repo.id) !== sideEffectToken.authorizedRootsRevision
  ) {
    return false
  }
  // Owner observations registered their roots when published; folder and non-local listings register here.
  if (!sideEffectToken) {
    rememberLocalWorktreeRoots(store, repo, gitWorktrees)
  }
  // Lineage depends on metadata retention decisions; both pruning passes must share the hygiene cadence.
  if (hygieneDue) {
    pruneLineageForMissingRepoWorktrees(
      store,
      repo,
      gitWorktrees,
      preservedMetadataCandidateIds ? { preservedMetadataCandidateIds } : undefined
    )
  }
  return true
}

export function rememberLocalWorktreeRoots(
  store: Store,
  repo: Repo,
  gitWorktrees: GitWorktreeInfo[],
  listing: { wslDistro?: string } = {}
): void {
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    return
  }
  // Reuse listing roots for authorization to avoid another Git scan and macOS folder-permission prompts.
  registerWorktreeRootsForRepo(
    store,
    repo,
    [repo.path, ...gitWorktrees.map((worktree) => worktree.path)],
    listing
  )
}

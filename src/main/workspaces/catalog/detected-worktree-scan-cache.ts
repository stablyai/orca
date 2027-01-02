import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import type { Store } from '../../persistence/loading-store/store'
import type { Repo } from '#shared/repository/repo-types'
import { getLocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { withRepositoryGitCause } from '../../git/repository-git-cause'
import { listRepoWorktreesForDetectedScan } from './repo-worktrees'
import {
  getRegisteredWorktreeRootsRevision,
  registerWorktreeRootsForRepo
} from '../authorized-roots/registered-worktree-roots-cache'
import type { NativeLocalWorktreeMetadataScanExpectation } from '../../persistence/tracking-repos/missing-local-worktree-metadata-pruning'
import {
  bumpLocalWorktreeScanGeneration,
  getLocalWorktreeScanGeneration,
  isLocalWorktreeScanGenerationCurrent
} from './local-worktree-scan-generation'
import { pruneLineageForMissingRepoWorktrees } from './worktree-lineage-pruning'
import { requireLocalWorktreeMetadataPrune } from './local-worktree-metadata-prune-gate'
import { keptUnlistedLineageIds } from '../removal/kept-unlisted-worktrees'
import { pruneMetadataMissingFromAuthoritativeLocalScan } from './authoritative-local-worktree-metadata-pruning'
import { assertWslUncPathRunning, wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  invalidateWorktreeCatalogForRepo,
  isCurrentWorktreeCatalogObservation,
  peekWorktreeCatalog,
  readWorktreeCatalog
} from './repo-worktree-catalog-owner'
import {
  adaptiveWorktreeScanTtlMs,
  MAX_ADAPTIVE_DESKTOP_SCAN_TTL_MS,
  resolveWorktreeScanRuntime,
  watchedOversizedWorktreeScanTtlMs
} from '../../runtime/workspaces/catalog/runtime-worktree-scan-cache'
import { createLocalAdminFingerprintVerifier } from '../../runtime/workspaces/catalog/repo-worktree-admin-fingerprint'
import type { WorktreeCatalogRead } from './repo-worktree-catalog-observation'
import {
  claimWorktreeCatalogHygiene,
  needsWorktreeCatalogHygieneClaim,
  worktreeCatalogHygienePlan
} from './worktree-catalog-observation-hygiene'

// The sidebar accepts an observation this long after its scan finished; fresher demand refreshes the shared owner.
const DETECTED_WORKTREE_SCAN_CACHE_TTL_MS = 5_000

type DetectedWorktreeSideEffectToken = Readonly<{
  generation: number
  authorizedRootsRevision: number
  wslDistro?: string
  /** Owner authority for the observation, rechecked after every await before destructive work. */
  authorityCurrent?: () => boolean
}>

type DetectedWorktreeMetadataPrune = Readonly<{
  expectation: NativeLocalWorktreeMetadataScanExpectation
}>

type DetectedWorktreeScanResult = {
  gitWorktrees: GitWorktreeInfo[]
  selectedCheckoutCanonicalPath?: string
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
  // A stopped distro fails as unavailable (rows are retained) instead of booting it; host scans keep their ticks.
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
  const { observation, superseded } = await readDesktopWorktreeCatalog(
    store,
    repo,
    runtimeKey,
    localWorktreeGitOptions,
    true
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
    ...(observation.selectedCheckoutCanonicalPath
      ? { selectedCheckoutCanonicalPath: observation.selectedCheckoutCanonicalPath }
      : {}),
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

/** The sidebar's owner read; listings that never prune pass `claimsHygiene: false` and share its flights and TTL. */
export function readDesktopWorktreeCatalog(
  store: Store,
  repo: Repo,
  runtimeKey: string,
  gitOptions: { wslDistro?: string },
  claimsHygiene: boolean,
  verifyNow = false
): Promise<WorktreeCatalogRead> {
  const known = peekWorktreeCatalog(repo, runtimeKey)
  // WSL execution cannot be described by local admin reads; elsewhere unchanged repos skip `git worktree list`.
  const verifier = gitOptions.wslDistro
    ? undefined
    : createLocalAdminFingerprintVerifier(repo, known?.current ? known.observation : undefined)
  // Preserve last known observation metrics across invalidations so giant repos keep their adaptive TTL.
  const adaptiveTtlMs = adaptiveWorktreeScanTtlMs(
    DETECTED_WORKTREE_SCAN_CACHE_TTL_MS,
    known?.observation,
    MAX_ADAPTIVE_DESKTOP_SCAN_TTL_MS
  )
  const needsHygieneClaim = claimsHygiene ? needsWorktreeCatalogHygieneClaim(repo) : undefined
  const maxAgeMs = watchedOversizedWorktreeScanTtlMs(
    repo,
    adaptiveTtlMs,
    known,
    !verifyNow && verifier !== undefined && needsHygieneClaim?.() !== true
  )
  return readWorktreeCatalog(
    repo,
    runtimeKey,
    {
      kind: 'desktop',
      maxAgeMs,
      verifyNow,
      ...(verifier ? { verifier } : {}),
      ...(needsHygieneClaim ? { needsHygieneClaim } : {})
    },
    {
      scan: async () => {
        const worktrees = await withRepositoryGitCause(
          repo.path,
          gitOptions,
          { family: 'catalog', reason: 'desktop-catalog', cache: 'refresh' },
          () => listRepoWorktreesForDetectedScan(repo, gitOptions, verifyNow)
        )
        return worktrees.length > 0 ? { kind: 'rows', worktrees } : { kind: 'true-empty' }
      },
      ...worktreeCatalogHygienePlan(store, repo, gitOptions, claimsHygiene)
    }
  )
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
    const keptIds = await keptUnlistedLineageIds(store, repo, gitWorktrees)
    if (!generationCurrent() || !isCurrent()) {
      return false
    }
    pruneLineageForMissingRepoWorktrees(store, repo, gitWorktrees, {
      preservedMetadataCandidateIds: new Set([...(preservedMetadataCandidateIds ?? []), ...keptIds])
    })
  }
  return true
}

function rememberLocalWorktreeRoots(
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

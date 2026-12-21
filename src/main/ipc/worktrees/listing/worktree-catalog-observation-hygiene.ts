import type { Repo } from '../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { Store } from '../../../persistence/loading-store/store'
import type { NativeLocalWorktreeMetadataScanExpectation } from '../../../persistence/tracking-repos/missing-local-worktree-metadata-pruning'
import type {
  WorktreeCatalogFlightPlan,
  WorktreeCatalogObservation,
  WorktreeCatalogWitness
} from '../../../workspaces/catalog/repo-worktree-catalog-observation'
import {
  getLocalWorktreeMetadataPruneInputsGeneration,
  isLocalWorktreeMetadataPruneDue,
  markLocalWorktreeMetadataPruneStarted,
  recordLocalWorktreeListingForPruneGate,
  requireLocalWorktreeMetadataPrune
} from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'
import {
  getRegisteredWorktreeRootsRevision,
  registerWorktreeRootsForRepo
} from '../removal/registered-worktree-roots-cache'

export type WorktreeCatalogHygieneClaim = Readonly<{
  generation: number
  authorizedRootsRevision: number
  hygieneDue: boolean
  expectation?: NativeLocalWorktreeMetadataScanExpectation
}>

type UnclaimedExpectationCacheEntry = {
  generation: number
  store: Store
  settings: unknown
  repoPath: string
  repoHostId: string
  expectation: NativeLocalWorktreeMetadataScanExpectation
}

// Reuse an unclaimed metadata expectation across repeated runtime scans while prune inputs remain
// unchanged so large profiles do not rebuild `worktreeMeta` snapshots on every runtime poll.
const unclaimedExpectationByRepo = new Map<string, UnclaimedExpectationCacheEntry>()

// The runtime and desktop can start each other's scan, but share one store per profile.
const listingChangedByStore = new WeakMap<
  Pick<Store, 'getRepos'>,
  { id: symbol; notify: (repoId: string) => void }
>()

export function registerWorktreeListingChanged(
  store: Pick<Store, 'getRepos'>,
  notify: (repoId: string) => void
): void {
  listingChangedByStore.set(store, { id: Symbol(), notify })
}

/** Pre-scan facts for every flight; only readers that prune claim the evidence gate (#17775). */
export function worktreeCatalogHygienePlan(
  store: Store,
  repo: Repo,
  gitOptions: { wslDistro?: string },
  claimsHygiene: boolean
): Pick<WorktreeCatalogFlightPlan, 'captureWitness' | 'observed' | 'observerId'> {
  const observer = listingChangedByStore.get(store)
  return {
    observerId: observer?.id,
    captureWitness: () => {
      const authorizedRootsRevision = getRegisteredWorktreeRootsRevision(repo.id)
      // Capture pre-scan hygiene expectations whenever prune is due (even on runtime-initiated scans)
      // so desktop readers can reuse fresh runtime observations without launching a second Git scan.
      // Only mark prune started immediately when this caller owns hygiene; otherwise claimWorktreeCatalogHygiene marks it on claim.
      const hygieneDue = isLocalWorktreeMetadataPruneDue(repo.id)
      const capturedGeneration = getLocalWorktreeMetadataPruneInputsGeneration(repo.id)
      const markedStarted = claimsHygiene && hygieneDue
      if (markedStarted) {
        unclaimedExpectationByRepo.delete(repo.id)
        markLocalWorktreeMetadataPruneStarted(repo.id, capturedGeneration)
      }
      // WSL/UNC aliases cannot establish native destructive expectations.
      let expectation: NativeLocalWorktreeMetadataScanExpectation | undefined
      if (hygieneDue && !gitOptions.wslDistro) {
        const settings = store.getSettings?.()
        const repoHostId = getRepoExecutionHostId(repo)
        const cached = !claimsHygiene ? unclaimedExpectationByRepo.get(repo.id) : undefined
        if (
          cached &&
          cached.generation === capturedGeneration &&
          cached.store === store &&
          cached.settings === settings &&
          cached.repoPath === repo.path &&
          cached.repoHostId === repoHostId
        ) {
          expectation = cached.expectation
        } else {
          expectation = store.captureNativeLocalWorktreeMetadataScanExpectation?.(repo)
          if (!claimsHygiene && expectation) {
            unclaimedExpectationByRepo.set(repo.id, {
              generation: capturedGeneration,
              store,
              settings,
              repoPath: repo.path,
              repoHostId,
              expectation
            })
          }
        }
      }
      const witness: WorktreeCatalogWitness = {
        authorizedRootsRevision,
        hygieneDue,
        ...(expectation ? { expectation } : {}),
        rootsRevision: authorizedRootsRevision,
        claimPruneStart:
          hygieneDue && !markedStarted
            ? () => {
                unclaimedExpectationByRepo.delete(repo.id)
                markLocalWorktreeMetadataPruneStarted(repo.id, capturedGeneration)
              }
            : undefined,
        release: () => {
          if (markedStarted) {
            requireLocalWorktreeMetadataPrune(repo.id)
          }
        }
      }
      return witness
    },
    observed: (observation, announceListingChange) => {
      const worktrees = observation.outcome.kind === 'rows' ? observation.outcome.worktrees : []
      // Changed listings invalidate hygiene conclusions even when native events were lost.
      // Tag eligible prunable linked rows so both `rm -rf` and later `git worktree prune` change the fingerprint.
      const changed = recordLocalWorktreeListingForPruneGate(
        repo.id,
        worktrees.map((w) =>
          w.prunable && !w.isMainWorktree && !w.locked && !w.removalError && !w.removing
            ? `${w.path}\x01prunable`
            : w.path
        )
      )
      const witness = observation.witness
      if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
        return
      }
      if (
        witness &&
        getRegisteredWorktreeRootsRevision(repo.id) === witness.authorizedRootsRevision
      ) {
        // Reuse listing roots for authorization to avoid another Git scan and macOS folder-permission prompts.
        registerWorktreeRootsForRepo(
          store,
          repo,
          [repo.path, ...worktrees.map((worktree) => worktree.path)],
          gitOptions
        )
        witness.rootsRevision = getRegisteredWorktreeRootsRevision(repo.id)
      }
      if (changed && observation.outcome.kind === 'rows' && announceListingChange) {
        observer?.notify(repo.id)
      }
    }
  }
}

/** The once-only destructive claim on a still-current observation; older rows never get new expectations. */
export function claimWorktreeCatalogHygiene(
  observation: WorktreeCatalogObservation
): WorktreeCatalogHygieneClaim | null {
  const witness = observation.witness
  if (!witness) {
    return null
  }
  observation.witness = undefined
  witness.claimPruneStart?.()
  return {
    generation: observation.generation,
    authorizedRootsRevision: witness.rootsRevision,
    hygieneDue: witness.hygieneDue,
    ...(witness.expectation ? { expectation: witness.expectation } : {})
  }
}

/** A pruning reader must not settle for rows observed without its pre-scan claim while hygiene is due. */
export function needsWorktreeCatalogHygieneClaim(repo: Repo): () => boolean {
  return () => isLocalWorktreeMetadataPruneDue(repo.id)
}

import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  hostedReviewForBranchOutcome,
  isPositiveHostedReviewNumber
} from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import { getRepoIdFromWorktreeId, worktreeIdentityKey } from '../../../shared/worktree/id'
import { readAllWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  mapWorkspaceCleanupWithConcurrency,
  throwIfWorkspaceCleanupScanAborted,
  WorkspaceCleanupScanCancelledError,
  withWorkspaceCleanupTimeout
} from '../../ipc/workspace-cleanup/workspace-cleanup-scan-primitives'
import type {
  WorkspaceCleanupGiteaReview,
  WorkspaceCleanupGiteaReviews
} from './workspace-cleanup-gitea-review'

export type WorkspaceCleanupGiteaRuntime = Partial<
  Pick<OrcaRuntimeService, 'getHostedReviewForBranch'>
>

const MAX_READS_PER_PASS = 16
const READ_CONCURRENCY = 2
const WAIT_MS = 10_000
// Only a cursor survives a pass; provider answers are never persisted as GitHub cache entries.
const nextTargetByRuntime = new WeakMap<WorkspaceCleanupGiteaRuntime, number>()

/** Read explicit local Gitea/Forgejo links before the offline Git scan, including headless hosts. */
export async function readWorkspaceCleanupGiteaReviews(args: {
  store: RuntimeStore
  runtime?: WorkspaceCleanupGiteaRuntime
  worktreeIds?: readonly string[]
  rotate?: boolean
  signal?: AbortSignal
}): Promise<WorkspaceCleanupGiteaReviews> {
  const { store, runtime, signal } = args
  const reviews = new Map<string, WorkspaceCleanupGiteaReview>()
  if (!runtime?.getHostedReviewForBranch) {
    return reviews
  }
  throwIfWorkspaceCleanupScanAborted(signal)
  const repos = store.getRepos()
  const repoCounts = new Map<string, number>()
  for (const repo of repos) {
    repoCounts.set(repo.id, (repoCounts.get(repo.id) ?? 0) + 1)
  }
  const localRepos = new Map(
    repos
      .filter(
        (repo) =>
          !isFolderRepo(repo) &&
          getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
          repoCounts.get(repo.id) === 1
      )
      .map((repo) => [repo.id, repo])
  )
  const selected = args.worktreeIds ? new Set(args.worktreeIds.map(worktreeIdentityKey)) : null
  const targets = Object.entries(readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID))
    .flatMap(([id, meta]) => {
      const repo = localRepos.get(getRepoIdFromWorktreeId(id))
      return repo &&
        isPositiveHostedReviewNumber(meta.linkedGiteaPR) &&
        (!selected || selected.has(worktreeIdentityKey(id)))
        ? [{ id, repo, number: meta.linkedGiteaPR }]
        : []
    })
    .sort((a, b) => a.id.localeCompare(b.id))
  if (targets.length === 0) {
    return reviews
  }
  const grouped = new Map<string, (typeof targets)[number] & { worktreeIds: string[] }>()
  for (const target of targets) {
    const key = JSON.stringify([target.repo.id, target.repo.path, target.number])
    const existing = grouped.get(key)
    if (existing) {
      existing.worktreeIds.push(target.id)
    } else {
      grouped.set(key, { ...target, worktreeIds: [target.id] })
    }
  }
  const uniqueTargets = [...grouped.values()]
  const rotate = args.rotate ?? !selected
  const start = rotate ? (nextTargetByRuntime.get(runtime) ?? 0) % uniqueTargets.length : 0
  const ordered = [...uniqueTargets.slice(start), ...uniqueTargets.slice(0, start)]
  // A selected folder must cover every member; the shared deadline still bounds the pass.
  const batch = selected ? ordered : ordered.slice(0, MAX_READS_PER_PASS)
  if (rotate) {
    nextTargetByRuntime.set(runtime, (start + batch.length) % uniqueTargets.length)
  }
  try {
    await withWorkspaceCleanupTimeout(
      async (readSignal) => {
        await mapWorkspaceCleanupWithConcurrency(batch, READ_CONCURRENCY, async (target) => {
          if (readSignal.aborted) {
            return
          }
          try {
            const outcome = hostedReviewForBranchOutcome(
              await runtime.getHostedReviewForBranch!({
                repoSelector: `id:${target.repo.id}`,
                // An explicit number avoids an unrelated branch-list scan or branch fallback.
                branch: '',
                linkedGiteaPR: target.number,
                admissionTier: 'background',
                force: true,
                reportReadOutcome: true
              })
            )
            const review = outcome.review
            const owners = store.getRepos().filter((repo) => repo.id === target.repo.id)
            if (
              !readSignal.aborted &&
              owners.length === 1 &&
              owners[0]?.path === target.repo.path &&
              getRepoExecutionHostId(owners[0]) === LOCAL_EXECUTION_HOST_ID &&
              outcome.readOutcome === 'provider' &&
              review?.provider === 'gitea' &&
              review.number === target.number
            ) {
              const verifiedAt = Date.now()
              for (const id of target.worktreeIds) {
                reviews.set(worktreeIdentityKey(id), {
                  repoId: target.repo.id,
                  repoPath: target.repo.path,
                  number: target.number,
                  review: { ...review },
                  verifiedAt
                })
              }
            }
          } catch {
            // Unavailable reviews cannot clear a review hold or prove a merge.
          }
        })
      },
      WAIT_MS,
      'Timed out reading Gitea cleanup reviews.',
      signal
    )
  } catch (error) {
    if (error instanceof WorkspaceCleanupScanCancelledError) {
      throw error
    }
  }
  throwIfWorkspaceCleanupScanAborted(signal)
  // Timed-out provider calls may finish later; they cannot amend this pass's evidence.
  return new Map(reviews)
}

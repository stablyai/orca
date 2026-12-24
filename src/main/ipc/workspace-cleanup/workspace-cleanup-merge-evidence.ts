import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import { resolveDefaultBaseRefViaExec } from '../../../shared/git/refs/git-default-base-ref'
import { localBranchHasNoUnmergedChanges } from '../../git/refs/resolution/local-branch-merge-proof'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  readWorkspaceReviewPR,
  type PRCacheView
} from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import {
  resolveWorktreeAddBaseRef,
  worktreeBaseRefFamily
} from '../../../shared/worktree/base-refs/base-ref'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorkspaceCleanupMergeEvidence } from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { LocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

type CleanupGit = (argv: string[]) => Promise<{ stdout: string }>

/** One scan's branch lookups for a repo: `refs/heads` and `refs/remotes` are shared by all of its worktrees. */
export type WorkspaceCleanupRepoRefs = {
  defaultBaseRef: () => Promise<string | null>
  commitOid: (qualifiedRef: string) => Promise<string | null>
}

function cleanupGit(
  cwd: string,
  signal: AbortSignal | undefined,
  localGitOptions: LocalProjectWorktreeGitOptions = {}
): CleanupGit {
  const env = offlineGitEnv()
  return (argv) =>
    gitExecFileAsync(argv, {
      cwd,
      env,
      ...localGitOptions,
      admissionTier: 'background',
      ...(signal ? { signal } : {})
    })
}

/** Runs under the scan's signal, not a row's deadline, so one slow row cannot leave a cancelled answer for the rest. */
export function createWorkspaceCleanupRepoRefs(
  repo: Repo,
  signal?: AbortSignal,
  localGitOptions: LocalProjectWorktreeGitOptions = {}
): WorkspaceCleanupRepoRefs {
  const git = cleanupGit(repo.path, signal, localGitOptions)
  let defaultBaseRef: Promise<string | null> | undefined
  const commitOids = new Map<string, Promise<string | null>>()
  return {
    defaultBaseRef: () => (defaultBaseRef ??= resolveDefaultBaseRefViaExec(git)),
    commitOid: (qualifiedRef) => {
      let oid = commitOids.get(qualifiedRef)
      if (!oid) {
        oid = resolveCommitOid(git, qualifiedRef)
        commitOids.set(qualifiedRef, oid)
      }
      return oid
    }
  }
}

/** Offline: local refs and the cached PR only, so a stale cache can miss a merge but never invent one. */
export async function readWorkspaceCleanupMergeEvidence(
  worktree: Worktree,
  repo: Repo,
  prCache: PRCacheView<PRInfo>,
  repoRefs: WorkspaceCleanupRepoRefs,
  signal?: AbortSignal,
  coordinatorBranch?: string | null,
  options?: { missingCheckout?: boolean; localGitOptions?: LocalProjectWorktreeGitOptions }
): Promise<WorkspaceCleanupMergeEvidence | undefined> {
  try {
    return await withWorkspaceCleanupTimeout(
      (signal) =>
        readMergeEvidence(
          worktree,
          repoRefs,
          repo,
          prCache,
          signal,
          coordinatorBranch,
          options?.missingCheckout === true,
          options?.localGitOptions
        ),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out reading merge evidence.',
      signal
    )
  } catch (error) {
    if (error instanceof WorkspaceCleanupScanCancelledError) {
      throw error
    }
    return undefined
  }
}

/** Resolves a missing worktree's commit from the main repo without reading the main checkout's HEAD. */
export async function resolveWorkspaceCleanupMissingCheckoutHeadOid(
  worktree: Pick<Worktree, 'branch' | 'head'>,
  repoRefs: WorkspaceCleanupRepoRefs
): Promise<string | null> {
  const branchName = worktree.branch.replace(/^refs\/heads\//, '').trim()
  if (branchName.length > 0) {
    const branchOid = await repoRefs.commitOid(`refs/heads/${branchName}`)
    if (branchOid) {
      return branchOid
    }
  }
  const head = worktree.head.trim()
  if (isFullGitObjectId(head) && !/^0+$/.test(head)) {
    return repoRefs.commitOid(head)
  }
  return null
}

async function readMergeEvidence(
  worktree: Worktree,
  repoRefs: WorkspaceCleanupRepoRefs,
  repo: Repo,
  prCache: PRCacheView<PRInfo>,
  signal: AbortSignal,
  coordinatorBranch: string | null | undefined,
  missingCheckout: boolean,
  localGitOptions: LocalProjectWorktreeGitOptions = {}
): Promise<WorkspaceCleanupMergeEvidence | undefined> {
  const gitCwd = missingCheckout ? repo.path : worktree.path
  const git = cleanupGit(gitCwd, signal, localGitOptions)
  const baseOid = await resolveWorkspaceCleanupBaseOid(worktree, repo, repoRefs)
  // Read HEAD now: the listing's head can predate an agent's newest commit.
  const headOid = missingCheckout
    ? await resolveWorkspaceCleanupMissingCheckoutHeadOid(worktree, repoRefs)
    : await resolveCommitOid(git, 'HEAD')
  if (!baseOid || !headOid) {
    return undefined
  }
  const aheadOfDefault = Number.parseInt(
    (await git(['rev-list', '--count', `${baseOid}..${headOid}`])).stdout.trim(),
    10
  )
  if (!Number.isFinite(aheadOfDefault)) {
    return undefined
  }
  const branchName = worktree.branch.replace(/^refs\/heads\//, '')
  // Verify the branch under the proof's replacement policy, then pin both proofs to that tip.
  // Prove against the target alone: the default target list includes the worktree's HEAD, the branch itself.
  let branchAtHead: Promise<boolean> | undefined
  const isBranchAtHead = (): Promise<boolean> =>
    (branchAtHead ??=
      branchName.length > 0
        ? resolveCommitOid(
            (argv) => git(['--no-replace-objects', ...argv]),
            `refs/heads/${branchName}`
          ).then((oid) => oid === headOid)
        : Promise.resolve(false))
  const headLandedIn = async (targetOid: string): Promise<boolean> =>
    (await isBranchAtHead()) &&
    localBranchHasNoUnmergedChanges({
      cwd: gitCwd,
      branchName,
      branchOid: headOid,
      targetRefs: [targetOid],
      refreshRemoteTargets: false,
      options: { ...localGitOptions, signal }
    })
  const headInDefaultBranch = aheadOfDefault === 0 || (await headLandedIn(baseOid))
  const review = readWorkspaceReviewPR(worktree, repo, prCache)
  const head = headOid.toLowerCase()
  const reviewContainsHead =
    review?.state === 'merged' &&
    [review.headSha, review.confirmedContainedHeadOid].some(
      (oid) => oid?.trim().toLowerCase() === head
    )
  const mergedReview =
    review?.state === 'merged'
      ? {
          number: review.number,
          provider: 'github' as const,
          containsHead: reviewContainsHead,
          // aheadOfDefault === 0 already lands via Git ancestry; skip extra branch ref reads on already-merged rows.
          ...(reviewContainsHead && aheadOfDefault > 0 && (await isBranchAtHead())
            ? { headOid }
            : {})
        }
      : undefined
  const closedReview =
    review?.state === 'closed'
      ? {
          number: review.number,
          provider: 'github' as const
        }
      : undefined
  // Only worth proving when HEAD has not already landed another way.
  const coordinatorOid =
    coordinatorBranch && !headInDefaultBranch && mergedReview?.containsHead !== true
      ? await repoRefs.commitOid(`refs/heads/${coordinatorBranch}`)
      : null
  const headInCoordinatorBranch =
    coordinatorOid === null
      ? undefined
      : (await git(['rev-list', '--count', `${coordinatorOid}..${headOid}`])).stdout.trim() ===
          '0' || (await headLandedIn(coordinatorOid))
  return {
    headInDefaultBranch,
    aheadOfDefault,
    ...(headInCoordinatorBranch !== undefined ? { headInCoordinatorBranch } : {}),
    ...(mergedReview ? { mergedReview } : {}),
    ...(closedReview ? { closedReview } : {})
  }
}

// Only GitHub PR state is cached in main today; non-GitHub providers have no persisted main cache.
export function hasOpenCachedGitHubPR(
  worktree: Worktree,
  repo: Repo,
  prCache: PRCacheView<PRInfo>
): boolean {
  const state = readWorkspaceReviewPR(worktree, repo, prCache)?.state
  return state === 'open' || state === 'draft'
}

/** First resolvable of worktree base, project base, repo default; a pinned OID is not a branch the work could land in. */
export async function resolveWorkspaceCleanupBaseOid(
  worktree: Worktree,
  repo: Repo,
  repoRefs: WorkspaceCleanupRepoRefs
): Promise<string | null> {
  const branchName = worktree.branch.replace(/^refs\/heads\//, '')
  for (const candidate of [worktree.baseRef, repo.worktreeBaseRef]) {
    const ref = candidate?.trim()
    if (!ref || isFullGitObjectId(ref)) {
      continue
    }
    const oid = await resolveBranchBaseOid(repoRefs, ref, branchName)
    if (oid) {
      return oid
    }
  }
  const defaultRef = await repoRefs.defaultBaseRef()
  return defaultRef ? resolveBranchBaseOid(repoRefs, defaultRef, branchName) : null
}

/** Qualified so a tag cannot shadow the branch; a reused branch records itself (or its remote copy) as base, which would make every commit look landed. */
async function resolveBranchBaseOid(
  repoRefs: WorkspaceCleanupRepoRefs,
  ref: string,
  branchName: string
): Promise<string | null> {
  const qualified = await resolveWorktreeAddBaseRef(
    ref,
    async (candidate) => (await repoRefs.commitOid(candidate)) !== null
  )
  const family = worktreeBaseRefFamily(qualified)
  // Only a branch can hold landed work; a tag or a name that resolves to nothing is not a base.
  if (family === null || family === branchName) {
    return null
  }
  return repoRefs.commitOid(qualified)
}

async function resolveCommitOid(git: CleanupGit, ref: string): Promise<string | null> {
  if (ref.startsWith('-')) {
    return null
  }
  try {
    return (
      (await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).stdout.trim() || null
    )
  } catch {
    return null
  }
}

export async function readWorkspaceCleanupUnpushedCommitCount(
  worktree: Worktree,
  repo: Repo,
  repoRefs: WorkspaceCleanupRepoRefs,
  missingCheckout: boolean,
  signal?: AbortSignal,
  localGitOptions: LocalProjectWorktreeGitOptions = {}
): Promise<number | null> {
  try {
    const cwd = missingCheckout ? repo.path : worktree.path
    const result = await withWorkspaceCleanupTimeout(
      async (timeoutSignal) => {
        const commitRef = missingCheckout
          ? await resolveWorkspaceCleanupMissingCheckoutHeadOid(worktree, repoRefs)
          : 'HEAD'
        if (!commitRef) {
          return null
        }
        return gitExecFileAsync(['rev-list', '--count', commitRef, '--not', '--remotes'], {
          cwd,
          env: offlineGitEnv(),
          ...localGitOptions,
          admissionTier: 'background',
          signal: timeoutSignal
        })
      },
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out checking unpushed commits.',
      signal
    )
    if (!result) {
      return null
    }
    const count = Number.parseInt(result.stdout.trim(), 10)
    return Number.isFinite(count) ? count : null
  } catch (error) {
    if (error instanceof WorkspaceCleanupScanCancelledError) {
      throw error
    }
    return null
  }
}

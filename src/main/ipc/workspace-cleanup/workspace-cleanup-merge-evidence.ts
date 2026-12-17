import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import {
  resolveDefaultBaseRefViaExec,
  type GitExec
} from '../../../shared/git/refs/git-default-base-ref'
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
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'
import {
  compareCleanupBase,
  createTrackedCleanupDefault,
  readMatchingCleanupTip,
  resolveCommitOid,
  type CleanupBase
} from './workspace-cleanup-base-refs'

/** One scan's branch lookups for a repo: `refs/heads` and `refs/remotes` are shared by all of its worktrees. */
export type WorkspaceCleanupRepoRefs = {
  defaultBaseRef: () => Promise<string | null>
  trackedDefault: (branch: string, oid: string) => Promise<string | null>
  commitOid: (qualifiedRef: string) => Promise<string | null>
}

function cleanupGit(cwd: string, signal: AbortSignal | undefined): GitExec {
  const env = offlineGitEnv()
  return (argv) =>
    gitExecFileAsync(argv, {
      cwd,
      env,
      admissionTier: 'background',
      ...(signal ? { signal } : {})
    })
}

/** Runs under the scan's signal, not a row's deadline, so one slow row cannot leave a cancelled answer for the rest. */
export function createWorkspaceCleanupRepoRefs(
  repo: Repo,
  signal?: AbortSignal
): WorkspaceCleanupRepoRefs {
  const git = cleanupGit(repo.path, signal)
  let defaultBaseRef: Promise<string | null> | undefined
  const readDefault = () => (defaultBaseRef ??= resolveDefaultBaseRefViaExec(git))
  const commitOids = new Map<string, Promise<string | null>>()
  return {
    defaultBaseRef: readDefault,
    trackedDefault: createTrackedCleanupDefault(git, repo.gitRemoteIdentity, readDefault),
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
  options?: { missingCheckout?: boolean }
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
          options?.missingCheckout === true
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
  missingCheckout: boolean
): Promise<WorkspaceCleanupMergeEvidence | undefined> {
  const gitCwd = missingCheckout ? repo.path : worktree.path
  const git = cleanupGit(gitCwd, signal)
  const base = await resolveWorkspaceCleanupBase(worktree, repo, repoRefs)
  const branchName = worktree.branch.replace(/^refs\/heads\//, '')
  const verifiedTip =
    base?.upstream && !missingCheckout ? await readMatchingCleanupTip(git, branchName) : null
  // Read HEAD now: the listing's head can predate an agent's newest commit.
  const headOid = missingCheckout
    ? await resolveWorkspaceCleanupMissingCheckoutHeadOid(worktree, repoRefs)
    : (verifiedTip ?? (await resolveCommitOid(git, 'HEAD')))
  if (!base || !headOid) {
    return undefined
  }
  // Verify the branch under the proof's replacement policy, then pin both proofs to that tip.
  // Prove against the target alone: the default target list includes the worktree's HEAD, the branch itself.
  let branchAtHead: Promise<boolean> | undefined = verifiedTip ? Promise.resolve(true) : undefined
  const isBranchAtHead = (): Promise<boolean> =>
    (branchAtHead ??=
      branchName.length > 0
        ? resolveCommitOid(
            (argv) => git(['--no-replace-objects', ...argv]),
            `refs/heads/${branchName}`
          ).then((oid) => oid === headOid)
        : Promise.resolve(false))
  const { target, aheadOfDefault } = await compareCleanupBase(git, base, headOid, isBranchAtHead)
  if (!Number.isFinite(aheadOfDefault)) {
    return undefined
  }
  const trackedCheckout = target !== base.recorded && !missingCheckout
  const headLandedIn = async (targetOid: string): Promise<boolean> =>
    (await isBranchAtHead()) &&
    localBranchHasNoUnmergedChanges({
      cwd: gitCwd,
      branchName,
      branchOid: headOid,
      targetRefs: [targetOid],
      refreshRemoteTargets: false,
      options: { signal }
    })
  const headInDefaultBranch = aheadOfDefault === 0 || (await headLandedIn(target))
  const review = readWorkspaceReviewPR(worktree, repo, prCache)
  const head = headOid.toLowerCase()
  const reviewContainsHead =
    review?.state === 'merged' &&
    [review.headSha, review.confirmedContainedHeadOid].some(
      (oid) => oid?.trim().toLowerCase() === head
    )
  // Deletion still checks the local base, even if its upstream already contains HEAD.
  const verifiedHead =
    reviewContainsHead &&
    (aheadOfDefault > 0 || target !== base.recorded) &&
    (await isBranchAtHead())
  const mergedReview =
    review?.state === 'merged'
      ? {
          number: review.number,
          provider: 'github' as const,
          containsHead: reviewContainsHead,
          ...(verifiedHead ? { headOid } : {})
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
    ...(trackedCheckout && headInDefaultBranch
      ? { trackedDefaultHead: { branch: `refs/heads/${branchName}`, head: headOid } }
      : {}),
    ...(headInCoordinatorBranch !== undefined ? { headInCoordinatorBranch } : {}),
    ...(mergedReview ? { mergedReview } : {}),
    ...(closedReview ? { closedReview } : {})
  }
}

/** First resolvable of worktree base, project base, repo default; a pinned OID is not a branch the work could land in. */
export async function resolveWorkspaceCleanupBase(
  worktree: Worktree,
  repo: Repo,
  repoRefs: WorkspaceCleanupRepoRefs
): Promise<CleanupBase | null> {
  const branchName = worktree.branch.replace(/^refs\/heads\//, '')
  for (const candidate of [worktree.baseRef, repo.worktreeBaseRef]) {
    const ref = candidate?.trim()
    if (!ref || isFullGitObjectId(ref)) {
      continue
    }
    const base = await resolveBranchBase(repoRefs, ref, branchName)
    if (base) {
      return base
    }
  }
  const defaultRef = await repoRefs.defaultBaseRef()
  return defaultRef ? resolveBranchBase(repoRefs, defaultRef, branchName) : null
}

/** Qualified so a tag cannot shadow the branch; a reused branch records itself (or its remote copy) as base, which would make every commit look landed. */
async function resolveBranchBase(
  repoRefs: WorkspaceCleanupRepoRefs,
  ref: string,
  branchName: string
): Promise<CleanupBase | null> {
  const qualified = await resolveWorktreeAddBaseRef(
    ref,
    async (candidate) => (await repoRefs.commitOid(candidate)) !== null
  )
  const family = worktreeBaseRefFamily(qualified)
  // Only a branch can hold landed work; a tag or a name that resolves to nothing is not a base.
  if (family === null || family === branchName) {
    return null
  }
  const recorded = await repoRefs.commitOid(qualified)
  if (!recorded) {
    return null
  }
  const upstream =
    branchName && qualified.startsWith('refs/heads/')
      ? await repoRefs.trackedDefault(family, recorded)
      : null
  return { recorded, upstream }
}

export async function readWorkspaceCleanupUnpushedCommitCount(
  worktree: Worktree,
  repo: Repo,
  repoRefs: WorkspaceCleanupRepoRefs,
  missingCheckout: boolean,
  signal?: AbortSignal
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

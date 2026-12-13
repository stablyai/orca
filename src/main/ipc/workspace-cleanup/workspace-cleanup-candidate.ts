import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import { getWorktreeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import {
  readWorkspaceReviewPR,
  type PRCacheView
} from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import {
  createWorkspaceCleanupFingerprint,
  getWorkspaceCleanupAutomationRunReasons,
  getWorkspaceCleanupInactivityReasons,
  getWorkspaceCleanupMergeReasons,
  getWorkspaceCleanupOrchestrationWorkerReasons,
  isWorkspaceOldForCleanup,
  type WorkspaceCleanupAutomationRunLookup,
  type WorkspaceCleanupBlocker,
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupReason
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import {
  createEmptyWorkspaceCleanupGitEvidence,
  readWorkspaceCleanupGitEvidence
} from './workspace-cleanup-git-evidence'
import { appendWorkspaceCleanupItems } from './workspace-cleanup-scan-primitives'
import {
  getNewestWorkspaceCleanupDiffCommentAt,
  shortWorkspaceCleanupBranchName
} from '../../../shared/workspace-cleanup/workspace-cleanup-candidate-fields'
import type { WorkspaceCleanupGitRoute } from './workspace-cleanup-git-route'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { WorkspaceCleanupReleasedWorker } from './workspace-cleanup-orchestration-workers'
import type { WorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'
import type { WorkspaceCleanupRepoEvidenceReuse } from './workspace-cleanup-git-evidence-reuse'
import type { LocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import type { WorkspaceCleanupHostedReviewReader } from './workspace-cleanup-hosted-review'
import { isPositiveHostedReviewNumber } from '../../../shared/source-control/hosted-review/hosted-review-contracts'

export async function buildWorkspaceCleanupCandidate(args: {
  repo: Repo
  worktree: Worktree
  scannedAt: number
  route: WorkspaceCleanupGitRoute
  prCache: PRCacheView<PRInfo>
  skipGit: boolean
  forceGitCheck: boolean
  findAutomationRun: WorkspaceCleanupAutomationRunLookup
  releasedWorker?: WorkspaceCleanupReleasedWorker
  signal?: AbortSignal
  repoRefs: WorkspaceCleanupRepoRefs
  /** Background runner only: reuses a kept row's unchanged evidence. */
  gitEvidenceReuse?: WorkspaceCleanupRepoEvidenceReuse
  localGitOptions?: LocalProjectWorktreeGitOptions
  readHostedReview?: WorkspaceCleanupHostedReviewReader
}): Promise<WorkspaceCleanupCandidate> {
  const {
    repo,
    worktree,
    scannedAt,
    route,
    prCache,
    skipGit,
    forceGitCheck,
    releasedWorker,
    signal,
    repoRefs
  } = args
  const blockers: WorkspaceCleanupBlocker[] = []
  const reasons = getWorkspaceCleanupWorkspaceReasons(worktree, scannedAt, args.findAutomationRun)
  const repoIsFolder = isFolderRepo(repo)

  if (worktree.isMainWorktree) {
    blockers.push('main-worktree')
  }
  if (repoIsFolder) {
    blockers.push('folder-repo')
  }
  if (worktree.isPinned) {
    blockers.push('pinned')
  }
  if (!repoIsFolder && !worktree.isMainWorktree && hasOpenCachedGitHubPR(worktree, repo, prCache)) {
    blockers.push('open-pr')
  }
  const localContext = buildWorkspaceCleanupLocalContext(worktree)
  const shouldReadGit = shouldReadWorkspaceCleanupGitEvidence({
    repoIsFolder,
    blockers,
    worktree,
    skipGit,
    forceGitCheck
  })

  const coordinatorBranch = releasedWorker?.coordinatorBranch
  const reuse = args.gitEvidenceReuse
  const gitEvidence = !shouldReadGit
    ? createEmptyWorkspaceCleanupGitEvidence()
    : await readWorkspaceCleanupGitEvidence(
        worktree,
        repo,
        route,
        prCache,
        repoRefs,
        signal,
        coordinatorBranch,
        reuse ? (parts) => reuse.read(worktree, coordinatorBranch, parts) : undefined,
        args.localGitOptions,
        args.readHostedReview
      )
  const headLandedInGit =
    gitEvidence.merge?.headInDefaultBranch === true ||
    gitEvidence.merge?.headInCoordinatorBranch === true
  const hostedReview = gitEvidence.merge?.hostedReview
  const mergedReview = gitEvidence.merge?.mergedReview
  const hostedReviewContainsHead =
    mergedReview?.provider === hostedReview?.provider &&
    mergedReview?.number === hostedReview?.number &&
    mergedReview?.containsHead === true
  if (
    !repoIsFolder &&
    !worktree.isMainWorktree &&
    isPositiveHostedReviewNumber(worktree.linkedGiteaPR) &&
    (!hostedReview ||
      hostedReview.identityUnverified ||
      hostedReview.state === 'open' ||
      hostedReview.state === 'draft' ||
      (!headLandedInGit && !hostedReviewContainsHead))
  ) {
    blockers.push('open-pr')
  }
  appendWorkspaceCleanupItems(blockers, gitEvidence.blockers)
  appendWorkspaceCleanupItems(reasons, getWorkspaceCleanupMergeReasons(gitEvidence.merge))
  appendWorkspaceCleanupItems(
    reasons,
    getWorkspaceCleanupOrchestrationWorkerReasons(
      releasedWorker !== undefined,
      gitEvidence.merge,
      gitEvidence.headOnRemote
    )
  )

  const candidateWithoutFingerprint: WorkspaceCleanupCandidate = {
    worktreeId: worktree.id,
    repoId: repo.id,
    repoName: repo.displayName,
    connectionId: repo.connectionId ?? null,
    executionHostId: getWorktreeExecutionHostId(worktree, repo),
    displayName: worktree.displayName ?? '',
    branch: shortWorkspaceCleanupBranchName(gitEvidence.branch ?? worktree.branch),
    path: worktree.path,
    reasons,
    blockers: uniqueWorkspaceCleanupBlockers(blockers),
    lastActivityAt: worktree.lastActivityAt,
    ...(worktree.createdAt !== undefined ? { createdAt: worktree.createdAt } : {}),
    localContext,
    git: {
      clean: gitEvidence.clean,
      upstreamAhead: gitEvidence.upstreamAhead,
      upstreamBehind: gitEvidence.upstreamBehind,
      checkedAt: gitEvidence.checkedAt,
      ...(gitEvidence.dirtyFileCount !== undefined
        ? { dirtyFileCount: gitEvidence.dirtyFileCount }
        : {}),
      ...(gitEvidence.merge ? { merge: gitEvidence.merge } : {}),
      atRiskLocalFiles: gitEvidence.atRiskLocalFiles,
      ...(gitEvidence.missingCheckout ? { missingCheckout: true } : {})
    },
    fingerprint: ''
  }

  const fingerprint = createWorkspaceCleanupFingerprint({
    branch: candidateWithoutFingerprint.branch,
    head: worktree.head,
    gitClean: gitEvidence.clean,
    lastActivityAt: worktree.lastActivityAt
  })

  return {
    ...candidateWithoutFingerprint,
    reasons: uniqueWorkspaceCleanupReasons(reasons),
    blockers: uniqueWorkspaceCleanupBlockers(blockers),
    fingerprint
  }
}

export function buildWorkspaceCleanupCandidateFromError(
  repo: Repo,
  worktree: Worktree,
  scannedAt: number
): WorkspaceCleanupCandidate {
  return {
    worktreeId: worktree.id,
    repoId: repo.id,
    repoName: repo.displayName,
    connectionId: repo.connectionId ?? null,
    executionHostId: getWorktreeExecutionHostId(worktree, repo),
    displayName: worktree.displayName ?? '',
    branch: shortWorkspaceCleanupBranchName(worktree.branch),
    path: worktree.path,
    reasons: getWorkspaceCleanupInactivityReasonsForWorkspace(worktree, scannedAt),
    blockers: ['git-status-error'],
    lastActivityAt: worktree.lastActivityAt,
    ...(worktree.createdAt !== undefined ? { createdAt: worktree.createdAt } : {}),
    localContext: buildWorkspaceCleanupLocalContext(worktree),
    git: {
      clean: null,
      upstreamAhead: null,
      upstreamBehind: null,
      checkedAt: scannedAt
    },
    fingerprint: createWorkspaceCleanupFingerprint({
      branch: shortWorkspaceCleanupBranchName(worktree.branch),
      head: worktree.head,
      gitClean: null,
      lastActivityAt: worktree.lastActivityAt
    })
  }
}

export function buildWorkspaceCleanupLocalContext(
  worktree: Pick<Worktree, 'diffComments'>
): WorkspaceCleanupCandidate['localContext'] {
  return {
    terminalTabCount: 0,
    cleanEditorTabCount: 0,
    browserTabCount: 0,
    diffCommentCount: worktree.diffComments?.length ?? 0,
    newestDiffCommentAt: getNewestWorkspaceCleanupDiffCommentAt(worktree.diffComments)
  }
}

export function isWorkspaceInactiveForCleanup(
  workspace: Pick<Worktree, 'isArchived' | 'lastActivityAt'>,
  scannedAt: number
): boolean {
  return isWorkspaceOldForCleanup(workspace, scannedAt)
}

export function getWorkspaceCleanupInactivityReasonsForWorkspace(
  workspace: Pick<Worktree, 'isArchived' | 'lastActivityAt'>,
  scannedAt: number
): WorkspaceCleanupReason[] {
  return getWorkspaceCleanupInactivityReasons(workspace, scannedAt)
}

/** One lazy run snapshot per scan; worktrees without automation provenance skip listing run history. */
export function createWorkspaceCleanupAutomationRunLookup(
  store: Pick<RuntimeStore, 'listAutomationRuns'>
): WorkspaceCleanupAutomationRunLookup {
  let runsById: Map<string, ReturnType<WorkspaceCleanupAutomationRunLookup> & object> | null = null
  return (runId) => {
    if (!runsById) {
      runsById = new Map((store.listAutomationRuns?.() ?? []).map((run) => [run.id, run]))
    }
    return runsById.get(runId)
  }
}

function getWorkspaceCleanupWorkspaceReasons(
  worktree: Worktree,
  scannedAt: number,
  findAutomationRun: WorkspaceCleanupAutomationRunLookup
): WorkspaceCleanupReason[] {
  return [
    ...getWorkspaceCleanupInactivityReasonsForWorkspace(worktree, scannedAt),
    ...getWorkspaceCleanupAutomationRunReasons(worktree.automationProvenance, findAutomationRun)
  ]
}

function shouldReadWorkspaceCleanupGitEvidence(args: {
  repoIsFolder: boolean
  blockers: WorkspaceCleanupBlocker[]
  worktree: Worktree
  skipGit: boolean
  forceGitCheck: boolean
}): boolean {
  const { repoIsFolder, blockers, worktree, skipGit, forceGitCheck } = args
  if ((skipGit && !forceGitCheck) || repoIsFolder || worktree.isMainWorktree) {
    return false
  }
  // Pinned rows remain removable: defer broad-scan Git work, but require forced confirmation-time evidence.
  if (blockers.includes('pinned') && !forceGitCheck) {
    return false
  }
  if (blockers.includes('main-worktree') || blockers.includes('folder-repo')) {
    return false
  }

  // Inactivity drives recommendations; Git evidence guards dirty and local-only work during removal.
  return true
}

// Only GitHub PR state is cached in main today; non-GitHub providers have no persisted main cache.
function hasOpenCachedGitHubPR(
  worktree: Worktree,
  repo: Repo,
  prCache: PRCacheView<PRInfo>
): boolean {
  const state = readWorkspaceReviewPR(worktree, repo, prCache)?.state
  return state === 'open' || state === 'draft'
}

function uniqueWorkspaceCleanupBlockers(
  blockers: WorkspaceCleanupBlocker[]
): WorkspaceCleanupBlocker[] {
  return [...new Set(blockers)]
}

function uniqueWorkspaceCleanupReasons(
  reasons: WorkspaceCleanupReason[]
): WorkspaceCleanupReason[] {
  return [...new Set(reasons)]
}

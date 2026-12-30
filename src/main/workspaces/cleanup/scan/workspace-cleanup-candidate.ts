import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import { confirmedStoppedDistro } from '../../../git/worktrees/catalog/worktree-stopped-distro'
import type { Worktree } from '#shared/worktree/types'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { PRCacheView } from '#shared/sidebar-list/feed-facts/workspace-review-facts'
import {
  createWorkspaceCleanupFingerprint,
  getWorkspaceCleanupAutomationRunReasons,
  getWorkspaceCleanupInactivityReasons,
  getWorkspaceCleanupMergeReasons,
  isWorkspaceOldForCleanup,
  type WorkspaceCleanupAutomationRunLookup,
  type WorkspaceCleanupBlocker,
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupReason
} from '#shared/workspace-cleanup/workspace-cleanup'
import {
  createEmptyWorkspaceCleanupGitEvidence,
  readWorkspaceCleanupGitEvidence
} from './workspace-cleanup-git-evidence'
import { appendWorkspaceCleanupItems } from './workspace-cleanup-scan-primitives'
import {
  getNewestWorkspaceCleanupDiffCommentAt,
  shortWorkspaceCleanupBranchName
} from '#shared/workspace-cleanup/workspace-cleanup-candidate-fields'
import type { WorkspaceCleanupGitRoute } from './workspace-cleanup-git-route'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  getWorkspaceCleanupOrchestrationWorkerReasons,
  type WorkspaceCleanupReleasedWorker
} from './workspace-cleanup-orchestration-workers'
import { hasOpenCachedGitHubPR } from './workspace-cleanup-merge-evidence'
import {
  withCompanionGitEvidence,
  withFolderTaskMembersGitEvidence,
  type CleanupCompanion,
  type CleanupRepoReads
} from './workspace-cleanup-companion-evidence'
import { isCleanableFolderTaskWorkspace } from './workspace-cleanup-folder-task'
import type { LocalProjectWorktreeGitOptions } from '../../execution-host/project-runtime-git-options'

const UNREADABLE_GIT_BLOCKERS: ReadonlySet<WorkspaceCleanupBlocker> = new Set([
  'main-worktree',
  'folder-repo',
  'wsl-stopped'
])

export async function buildWorkspaceCleanupCandidate(args: {
  repo: Repo
  worktree: Worktree
  lockedByGit: boolean
  /** Its folder is in a WSL distro not known to run: nothing in it was read. */
  wslStopped?: boolean
  activityUnreadable?: boolean
  companionActivityUnreadable?: boolean
  unreadableActivityRepos?: readonly string[]
  scannedAt: number
  route: WorkspaceCleanupGitRoute
  prCache: PRCacheView<PRInfo>
  skipGit: boolean
  forceGitCheck: boolean
  findAutomationRun: WorkspaceCleanupAutomationRunLookup
  releasedWorker?: WorkspaceCleanupReleasedWorker
  signal?: AbortSignal
  repoReads: CleanupRepoReads
  companions: readonly CleanupCompanion[]
  localGitOptions?: LocalProjectWorktreeGitOptions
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
    signal
  } = args
  const blockers: WorkspaceCleanupBlocker[] = []
  const reasons = getWorkspaceCleanupWorkspaceReasons(worktree, scannedAt, args.findAutomationRun)
  const repoIsFolder = isFolderRepo(repo)
  const cleanableFolderTask = isCleanableFolderTaskWorkspace(repo, worktree)

  if (worktree.isMainWorktree) {
    blockers.push('main-worktree')
  }
  if (repoIsFolder && !cleanableFolderTask) {
    blockers.push('folder-repo')
  }
  if (args.lockedByGit) {
    blockers.push('locked-by-git')
  }
  if (args.wslStopped) {
    blockers.push('wsl-stopped')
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
    cleanableFolderTask,
    blockers,
    worktree,
    skipGit,
    forceGitCheck
  })

  const coordinatorBranch = releasedWorker?.coordinatorBranch
  const { repoRefs, reuse } = args.repoReads.forRepo(repo)
  const gitEvidence = !shouldReadGit
    ? createEmptyWorkspaceCleanupGitEvidence()
    : cleanableFolderTask
      ? await withFolderTaskMembersGitEvidence({
          ...args,
          coordinatorBranch,
          taskFolderRoot: worktree.taskFolderRoot!,
          allMembers: worktree.taskFolderMembers ?? []
        })
      : await withCompanionGitEvidence(
          () =>
            readWorkspaceCleanupGitEvidence(
              worktree,
              repo,
              route,
              prCache,
              repoRefs,
              signal,
              coordinatorBranch,
              reuse ? (parts) => reuse.read(worktree, coordinatorBranch, parts) : undefined,
              args.localGitOptions
            ),
          { ...args, coordinatorBranch }
        )
  const stoppedWslDistro = args.wslStopped
    ? await confirmedStoppedDistro(worktree.path)
    : gitEvidence.stoppedWslDistro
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

  // A folder Git confirms is gone has no files left to date it; its companions still do.
  const activityUnreadable = gitEvidence.missingCheckout
    ? args.companionActivityUnreadable
    : args.activityUnreadable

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
    ...(activityUnreadable && !worktree.isMainWorktree && (!repoIsFolder || cleanableFolderTask)
      ? { activityUnreadable: true }
      : {}),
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
      ...(gitEvidence.missingCheckout ? { missingCheckout: true } : {}),
      ...(stoppedWslDistro ? { stoppedWslDistro } : {}),
      ...(gitEvidence.blockersByRepo ? { blockersByRepo: gitEvidence.blockersByRepo } : {}),
      ...(gitEvidence.unmergedRepos ? { unmergedRepos: gitEvidence.unmergedRepos } : {}),
      ...(gitEvidence.extraRootFiles ? { extraRootFiles: gitEvidence.extraRootFiles } : {}),
      ...(args.unreadableActivityRepos?.length
        ? { unreadableActivityRepos: [...args.unreadableActivityRepos] }
        : {})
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
  scannedAt: number,
  lockedByGit: boolean,
  activityUnreadable: boolean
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
    blockers: lockedByGit ? ['locked-by-git', 'git-status-error'] : ['git-status-error'],
    lastActivityAt: worktree.lastActivityAt,
    ...(activityUnreadable ? { activityUnreadable: true } : {}),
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
      runsById = new Map(store.listAutomationRuns().map((run) => [run.id, run]))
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
  cleanableFolderTask: boolean
  blockers: WorkspaceCleanupBlocker[]
  worktree: Worktree
  skipGit: boolean
  forceGitCheck: boolean
}): boolean {
  const { repoIsFolder, cleanableFolderTask, blockers, worktree, skipGit, forceGitCheck } = args
  if (
    (skipGit && !forceGitCheck) ||
    (repoIsFolder && !cleanableFolderTask) ||
    worktree.isMainWorktree
  ) {
    return false
  }
  // Pinned rows remain removable: defer broad-scan Git work, but require forced confirmation-time evidence.
  if (blockers.includes('pinned') && !forceGitCheck) {
    return false
  }
  if (blockers.some((blocker) => UNREADABLE_GIT_BLOCKERS.has(blocker))) {
    return false
  }

  // Inactivity drives recommendations; Git evidence guards dirty and local-only work during removal.
  return true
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

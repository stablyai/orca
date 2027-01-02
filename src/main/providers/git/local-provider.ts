import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import type { GitRuntimeOptions } from '../../git/command-runner/git-runtime-options'
import { checkIgnoredPaths } from '../../git/source-control/ignores/check-ignored-paths'
import { checkoutBranch, listLocalBranches } from '../../git/worktrees/checkout/checkout'
import { getHistory, getHistoryRefs } from '../../git/source-control/history'
import { gitFastForward, gitFetch, gitPull, gitPush } from '../../git/remotes/remote'
import {
  getRemoteCommitUrl,
  getRemoteFileUrl,
  getRemoteRepoLink
} from '../../git/remotes/repo-remote-queries'
import type { ForgeRemoteResolvers } from '../../git/remotes/self-hosted-remote'
import { awaitWindowsHostGitEnvironmentReady } from '../../git/command-runner/host-routing/windows-host-git-environment'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  abortMerge,
  abortRebase,
  detectConflictOperation,
  readRebaseAutoStash
} from '../../git/source-control/mutations/git-conflict-operation'
import {
  bulkDiscardChanges,
  discardChanges
} from '../../git/source-control/mutations/discard-changes'
import { discardStagedChanges } from '../../git/source-control/mutations/discard-staged-changes'
import {
  bulkStageFiles,
  bulkUnstageFiles,
  resolveConflict,
  stageFile,
  stageWorktreeChanges,
  unstageFile
} from '../../git/source-control/mutations/staging'
import { commitChanges, completeMerge } from '../../git/source-control/mutations/commit-changes'
import { getBranchCompare } from '../../git/source-control/comparisons/branch-compare'
import { getCommitCompare } from '../../git/source-control/comparisons/commit-compare'
import { getCommitDiff } from '../../git/source-control/comparisons/commit-diff'
import { getDiff } from '../../git/source-control/diffs/file-diff'
import { getBlame } from '../../git/source-control/blame/git-blame-read'
import { getStagedCommitContext } from '../../git/source-control/mutations/staged-commit-context'
import { getStatus } from '../../git/source-control/status/status-read'
import { getSubmoduleStatus } from '../../git/source-control/submodules/submodule-status'
import { getUpstreamStatus } from '../../git/source-control/upstream/upstream'
import { listWorktrees } from '../../git/worktrees/catalog/worktree-scan-cache'
import type { IGitProvider } from './provider-contract'
import type { GitDiffContentOptions } from '../../git/source-control/diffs/git-blob-read'

/** Per-worktree execution options; build one provider per call and never cache it (WSL routing). */
export type LocalGitProviderOptions = GitRuntimeOptions & {
  diffContent?: GitDiffContentOptions
  forgeRemotes?: ForgeRemoteResolvers
  /** Shared symlinks Git cannot ignore. Lazy: only status and stage-all read the repo config. */
  getSharedLinkPaths?: (purpose: 'read' | 'stage') => readonly string[] | Promise<readonly string[]>
}

/** Methods needing extra local inputs, such as repo paths or pinned diffs, retain their existing call sites. */
export type LocalGitProvider = Omit<
  IGitProvider,
  | 'getBranchDiff'
  | 'addWorktree'
  | 'removeWorktree'
  | 'isGitRepoAsync'
  | 'worktreeIsClean'
  | 'renameCurrentBranch'
  | 'forceDeletePreservedBranch'
>

// Rare branch mutations load on first use; reads and everyday mutations stay eager.
const createBranchModule = () => import('../../git/worktrees/checkout/create-branch')
const commitActionsModule = () => import('../../git/worktrees/checkout/commit-actions')
const forkSyncModule = () => import('../../git/remotes/fork-sync')
const remoteRebaseModule = () => import('../../git/remotes/remote-rebase')
const rebaseContinueModule = () => import('../../git/source-control/mutations/rebase-continue')

export function createLocalGitProvider(options: LocalGitProviderOptions = {}): LocalGitProvider {
  const { getSharedLinkPaths = () => [], diffContent, forgeRemotes, ...base } = options
  const interactive = { ...base, admissionTier: 'interactive' as const }
  return {
    getStatus: async (worktreePath, statusOptions) => {
      // Shared directory symlinks do not match Git directory-only ignore rules.
      const signal = base.signal ?? statusOptions?.signal
      throwIfSignalAborted(signal)
      const sharedLinkPaths = await waitForPromiseWithSignal(
        Promise.resolve(getSharedLinkPaths('read')),
        signal
      )
      return getStatus(worktreePath, {
        ...statusOptions,
        ...base,
        admissionTier: statusOptions?.admissionTier ?? 'status',
        ...(sharedLinkPaths.length > 0 ? { sharedLinkPaths } : {})
      })
    },
    getSubmoduleStatus: (worktreePath, submodulePath, area = 'unstaged') =>
      getSubmoduleStatus(worktreePath, submodulePath, {
        ...interactive,
        ...(area === 'staged' ? { staged: true } : {})
      }),
    checkIgnoredPaths: (worktreePath, relativePaths) =>
      checkIgnoredPaths(worktreePath, relativePaths, interactive),
    getHistoryRefs: (worktreePath, query) => getHistoryRefs(worktreePath, query, interactive),
    getHistory: (worktreePath, historyOptions = {}) =>
      getHistory(worktreePath, { ...historyOptions, ...interactive }),
    commit: (worktreePath, message) => commitChanges(worktreePath, message, interactive),
    createBranch: async (worktreePath, name, startPoint) =>
      (await createBranchModule()).createBranch(worktreePath, name, startPoint, interactive),
    applyCommit: async (worktreePath, operation, commitId) =>
      (await commitActionsModule()).applyCommit(worktreePath, operation, commitId, interactive),
    recoverSequencer: async (worktreePath, operation, action, request) =>
      (await commitActionsModule()).recoverSequencer(
        worktreePath,
        operation,
        action,
        interactive,
        request
      ),
    completeMerge: (worktreePath) => completeMerge(worktreePath, interactive),
    getStagedCommitContext: (worktreePath) => getStagedCommitContext(worktreePath, interactive),
    getDiff: (worktreePath, filePath, staged, compareAgainstHead, oldPath) =>
      getDiff(worktreePath, filePath, staged, compareAgainstHead, {
        ...interactive,
        ...diffContent,
        ...(oldPath ? { oldPath } : {})
      }),
    getBlame: (worktreePath, filePath, knownHeadOid) =>
      getBlame(worktreePath, filePath, base, knownHeadOid),
    stageFile: (worktreePath, filePath) => stageFile(worktreePath, filePath, interactive),
    resolveConflict: (worktreePath, filePath, resolution) =>
      resolveConflict(worktreePath, filePath, resolution, interactive),
    unstageFile: (worktreePath, filePath) => unstageFile(worktreePath, filePath, interactive),
    bulkStageFiles: async (worktreePath, filePaths, scope) => {
      if (scope) {
        await stageWorktreeChanges(worktreePath, scope, {
          ...interactive,
          sharedLinkPaths: scope === 'all' ? await getSharedLinkPaths('stage') : []
        })
        return
      }
      await bulkStageFiles(worktreePath, filePaths, interactive)
    },
    bulkUnstageFiles: (worktreePath, filePaths) =>
      bulkUnstageFiles(worktreePath, filePaths, interactive),
    discardChanges: (worktreePath, filePath, otherProjects) =>
      discardChanges(worktreePath, filePath, interactive, otherProjects),
    bulkDiscardChanges: (worktreePath, filePaths, otherProjects) =>
      bulkDiscardChanges(worktreePath, filePaths, interactive, otherProjects),
    discardStagedChanges: (worktreePath, filePaths) =>
      discardStagedChanges(worktreePath, filePaths, interactive),
    detectConflictOperation: (worktreePath) => detectConflictOperation(worktreePath, base),
    abortMerge: (worktreePath, request) => abortMerge(worktreePath, interactive, request),
    abortRebase: (worktreePath, request) => abortRebase(worktreePath, interactive, request),
    continueRebase: async (worktreePath, action, request) =>
      (await rebaseContinueModule()).continueRebase(worktreePath, action, {
        ...interactive,
        ...request
      }),
    readRebaseAutoStash: (worktreePath) => readRebaseAutoStash(worktreePath, base),
    checkoutBranch: (worktreePath, branch, creation, detached, leaveSubmodules) =>
      checkoutBranch(worktreePath, branch, { ...interactive, detached, leaveSubmodules }, creation),
    listLocalBranches: (worktreePath) => listLocalBranches(worktreePath, base),
    getBranchCompare: (worktreePath, baseRef, compareOptions) =>
      getBranchCompare(worktreePath, baseRef, {
        ...base,
        admissionTier: compareOptions?.admissionTier ?? 'interactive'
      }),
    getCommitCompare: (worktreePath, commitId) =>
      getCommitCompare(worktreePath, commitId, interactive),
    getUpstreamStatus: (worktreePath, pushTarget, upstreamOptions) =>
      getUpstreamStatus(worktreePath, pushTarget, {
        ...base,
        ...(upstreamOptions?.divergedProbeMode
          ? { divergedProbeMode: upstreamOptions.divergedProbeMode }
          : {})
      }),
    pushBranch: (worktreePath, publish, pushTarget, pushOptions) =>
      gitPush(worktreePath, publish === true, pushTarget, {
        forceWithLease: pushOptions?.forceWithLease === true,
        pushLease: pushOptions?.pushLease,
        ...interactive
      }),
    pullBranch: (worktreePath, pushTarget, afterFetch) =>
      gitPull(worktreePath, pushTarget, interactive, afterFetch),
    fastForwardBranch: (worktreePath, pushTarget) =>
      gitFastForward(worktreePath, pushTarget, interactive),
    rebaseFromBase: async (worktreePath, baseRef) =>
      (await remoteRebaseModule()).gitPullRebaseFromBase(worktreePath, baseRef, interactive),
    fetchRemote: (worktreePath, pushTarget, forSync) =>
      gitFetch(worktreePath, pushTarget, interactive, forSync),
    syncForkDefaultBranch: async (worktreePath, expectedUpstream, resolveForkParent) =>
      (await forkSyncModule()).gitSyncForkDefaultBranch(worktreePath, expectedUpstream, {
        ...interactive,
        ...(resolveForkParent ? { resolveForkParent } : {})
      }),
    getCommitDiff: (worktreePath, args) =>
      getCommitDiff(worktreePath, args, { ...interactive, ...diffContent }),
    listWorktrees: (repoPath, listOptions) =>
      listWorktrees(repoPath, listOptions?.signal ? { ...base, signal: listOptions.signal } : base),
    exec: (args, cwd, execOptions) =>
      gitExecFileAsync(args, {
        ...base,
        cwd,
        ...(execOptions?.signal ? { signal: execOptions.signal } : {}),
        ...(execOptions?.timeoutMs === undefined ? {} : { timeout: execOptions.timeoutMs })
      }),
    getRemoteFileUrl: async (worktreePath, relativePath, line, endLine) => {
      await awaitWindowsHostGitEnvironmentReady({ ...base, cwd: worktreePath })
      return getRemoteFileUrl(worktreePath, relativePath, line, endLine, {
        ...base,
        forgeRemotes
      })
    },
    getRemoteCommitUrl: async (worktreePath, sha) => {
      await awaitWindowsHostGitEnvironmentReady({ cwd: worktreePath })
      return getRemoteCommitUrl(worktreePath, sha, { forgeRemotes })
    },
    getRemoteRepoLink: async (worktreePath) => {
      await awaitWindowsHostGitEnvironmentReady({ ...base, cwd: worktreePath })
      return getRemoteRepoLink(worktreePath, { ...base, forgeRemotes })
    }
  }
}

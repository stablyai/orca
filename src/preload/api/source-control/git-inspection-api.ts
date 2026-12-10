import type { GitBlameResult } from '../../../shared/git/blame/git-blame-types'
import type { GitDiffEncodingOptions } from '../../../shared/git/diff/git-diff-encoding'
import type {
  GitBranchCompareResult,
  GitCommitCompareResult,
  GitDiffResult
} from '../../../shared/git/diff/git-diff-compare-types'
import type { GitMutationInFlight } from '../../../shared/git/commands/git-mutation-in-flight'
import type {
  GitConflictOperation,
  GitStagingArea,
  GitStatusResult,
  GitUpstreamStatus
} from '../../../shared/git/status/git-status-types'
import type { GitPushTarget } from '../../../shared/worktree/types'
import type {
  NestedRepositoryStatusRequest,
  NestedRepositoryStatusResult
} from '../../../shared/git/status/nested-repository-status-types'
import type { WorktreeAtRiskLocalFiles } from '../../../shared/worktree/removal/at-risk-local-files'
import type {
  GitHistoryItemRef,
  GitHistoryOptions,
  GitHistoryResult
} from '../../../shared/git/history/git-history-types'
import type {
  CommitMessageAgentCapability,
  CommitMessageModelCapability
} from '../../../shared/source-control/ai/generation/commit-message-agent-spec'

export type GitInspectionApi = {
  status: (args: {
    worktreePath: string
    connectionId?: string
    admissionTier?: 'interactive' | 'status' | 'background'
    includeIgnored?: boolean
    includeLineStats?: boolean
    bypassEffectiveUpstreamNegativeCache?: boolean
    reuseLineStats?: boolean
    /** Merge-base OID to measure the branch line total against; omit to skip the work. */
    branchLineTotalMergeBase?: string
    requestToken?: string
    /** The active workspace's first status: a user act that may start its WSL distro. */
    wakeWslDistro?: boolean
  }) => Promise<GitStatusResult>
  cancelStatus: (args: { requestToken: string }) => Promise<void>
  setStatusUpstreamRefWatch: (args: {
    worktreeId: string
    worktreePath: string
    executionHostId: string
    connectionId?: string
    branch?: string
    upstreamName?: string
  }) => Promise<void>
  submoduleStatus: (args: {
    worktreePath: string
    submodulePath: string
    connectionId?: string
    area?: GitStagingArea
  }) => Promise<GitStatusResult>
  checkIgnored: (args: {
    worktreePath: string
    paths: string[]
    connectionId?: string
  }) => Promise<string[]>
  atRiskLocalFiles: (args: {
    worktreePath: string
    connectionId?: string
    /** Lets cancelAtRiskLocalFiles stop the scan once its preview closes. */
    requestToken?: string
  }) => Promise<WorktreeAtRiskLocalFiles>
  cancelAtRiskLocalFiles: (args: { requestToken: string }) => Promise<void>
  findHugeFoldersToIgnore: (args: { worktreePath: string }) => Promise<string[]>
  refs: (args: {
    worktreePath: string
    connectionId?: string
    query?: string
  }) => Promise<GitHistoryItemRef[]>
  history: (
    args: {
      worktreePath: string
      connectionId?: string
      wakeWslDistro?: boolean
    } & GitHistoryOptions
  ) => Promise<GitHistoryResult>
  conflictOperation: (args: {
    worktreePath: string
    connectionId?: string
  }) => Promise<GitConflictOperation>
  mutationInFlight: (args: {
    worktreePath: string
    connectionId?: string
  }) => Promise<GitMutationInFlight>
  diff: (args: {
    worktreePath: string
    filePath: string
    staged: boolean
    compareAgainstHead?: boolean
    encoding?: GitDiffEncodingOptions
    oldPath?: string
    connectionId?: string
    wakeWslDistro?: boolean
    taskFolderWorktreeId?: string
  }) => Promise<GitDiffResult>
  /** Status of repositories nested inside a registered local worktree; local only. */
  nestedStatuses: (args: NestedRepositoryStatusRequest) => Promise<NestedRepositoryStatusResult>
  /** A diff read from a repository nested inside a registered local worktree; local only. */
  nestedDiff: (args: {
    rootPath: string
    repositoryPath: string
    filePath: string
    staged: boolean
    compareAgainstHead?: boolean
    encoding?: GitDiffEncodingOptions
    oldPath?: string
    connectionId?: string
    wakeWslDistro?: boolean
  }) => Promise<GitDiffResult>
  branchCompare: (args: {
    worktreePath: string
    baseRef: string
    connectionId?: string
    admissionTier?: 'interactive' | 'status' | 'background'
  }) => Promise<GitBranchCompareResult>
  commitCompare: (args: {
    worktreePath: string
    commitId: string
    connectionId?: string
  }) => Promise<GitCommitCompareResult>
  upstreamStatus: (args: {
    worktreePath: string
    connectionId?: string
    pushTarget?: GitPushTarget
  }) => Promise<GitUpstreamStatus>
  branchDiff: (args: {
    worktreePath: string
    compare: {
      baseRef: string
      baseOid: string
      headOid: string
      mergeBase: string
    }
    filePath: string
    encoding?: GitDiffEncodingOptions
    oldPath?: string
    connectionId?: string
    wakeWslDistro?: boolean
  }) => Promise<GitDiffResult>
  commitDiff: (args: {
    worktreePath: string
    commitOid: string
    parentOid?: string | null
    filePath: string
    encoding?: GitDiffEncodingOptions
    oldPath?: string
    connectionId?: string
    wakeWslDistro?: boolean
  }) => Promise<GitDiffResult>
  discoverCommitMessageModels: (args: {
    agentId: string
    worktreePath?: string
    connectionId?: string
  }) => Promise<
    | {
        success: true
        capability: CommitMessageAgentCapability
        models: CommitMessageModelCapability[]
        defaultModelId: string
        catalogOrigin: 'probe' | 'spec'
      }
    | { success: false; error: string }
  >
  remoteFileUrl: (args: {
    worktreePath: string
    relativePath: string
    line: number
    endLine?: number
    connectionId?: string
  }) => Promise<string | null>
  remoteCommitUrl: (args: {
    worktreePath: string
    sha: string
    connectionId?: string
  }) => Promise<string | null>
  blame: (args: {
    worktreePath: string
    filePath: string
    knownHeadOid?: string
    connectionId?: string
  }) => Promise<GitBlameResult>
}

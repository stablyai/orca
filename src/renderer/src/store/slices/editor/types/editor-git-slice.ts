import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RemoteOpKind } from '@/lib/source-control/actions/source-control-primary-action-types'
import type { WorkspaceSessionHydrationOptions } from '@/lib/workspace/persistence/workspace-session-hydration-keys'
import type {
  GitBranchChangeEntry,
  GitBranchCompareSummary
} from '#shared/git/diff/git-diff-compare-types'
import type {
  GitBranchLineTotal,
  GitConflictKind,
  GitConflictOperation,
  GitPullResult,
  GitStatusEntry,
  GitStatusResult,
  GitUpstreamStatus,
  RebaseFromBaseResult
} from '#shared/git/status/git-status-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { GitPushLease, GitPushTarget } from '#shared/worktree/types'
import type {
  PendingEditorFocusRequest,
  PendingEditorReveal,
  PendingMarkdownAnchor
} from './pending-editor-reveal'
import type { FileSearchWorktreeState } from './file-search-worktree-state'
import type { GitRuntimeOperationOptions } from './git-runtime-operation'

export type EditorGitSlice = {
  editorCursorLine: Record<string, number>
  setEditorCursorLine: (fileId: string, line: number) => void

  gitStatusByWorktree: Record<string, GitStatusEntry[]>
  gitStatusHostByWorktree: Record<string, ExecutionHostId | null>
  gitStatusHeadByWorktree: Record<string, string>
  /** True when the last successful Git status reported `core.ignorecase=true` for this checkout. */
  gitStatusIgnoreCaseByWorktree: Record<string, true>
  gitRebaseIndexObservationByWorktree: Record<string, string | undefined>
  /** The paused operation's run identity from the last status read; Abort is bound to it. */
  gitOperationRunIdentityByWorktree: Record<string, string | null | undefined>
  // Why: set when status hit the entry limit; SCM shows "too many changes" and pauses polling. `{ limit }` when huge, else absent.
  gitStatusHugeByWorktree: Record<string, { limit: number }>
  // Git's error from the latest failed status read; entries keep the last successful read.
  gitStatusReadErrorByWorktree: Record<string, string>
  // Why: absent means "not known exact" (stale fork point, old server, capped listing); never fall back to a previous total.
  gitBranchLineTotalByWorktree: Record<string, GitBranchLineTotal | null>
  gitIgnoredPathsByWorktree: Record<string, string[]>
  gitConflictOperationByWorktree: Record<string, GitConflictOperation>
  trackedConflictPathsByWorktree: Record<string, Record<string, GitConflictKind>>
  trackConflictPath: (worktreeId: string, path: string, conflictKind: GitConflictKind) => void
  setGitStatus: (
    worktreeId: string,
    status: GitStatusResult,
    ownerHostId?: ExecutionHostId | null
  ) => void
  // Why: clears stale Rebasing/Merging badges on non-active worktrees without a full git status poll.
  setConflictOperation: (worktreeId: string, operation: GitConflictOperation) => void
  remoteStatusesByWorktree: Record<string, GitUpstreamStatus>
  setUpstreamStatus: (worktreeId: string, status: GitUpstreamStatus) => void
  isRemoteOperationActive: boolean
  remoteOperations: { worktreeId: string; kind: RemoteOpKind }[]
  beginRemoteOperation: (kind: RemoteOpKind, worktreeId: string) => () => void
  fetchUpstreamStatus: (
    worktreeId: string,
    worktreePath: string,
    connectionId?: string,
    pushTarget?: GitPushTarget,
    options?: GitRuntimeOperationOptions
  ) => Promise<GitUpstreamStatus | null>
  pushBranch: (
    worktreeId: string,
    worktreePath: string,
    publish?: boolean,
    connectionId?: string,
    pushTarget?: GitPushTarget,
    options?: GitRuntimeOperationOptions & { forceWithLease?: boolean; pushLease?: GitPushLease }
  ) => Promise<void>
  pullBranch: (
    worktreeId: string,
    worktreePath: string,
    connectionId?: string,
    pushTarget?: GitPushTarget,
    options?: GitRuntimeOperationOptions
  ) => Promise<void>
  fastForwardBranch: (
    worktreeId: string,
    worktreePath: string,
    connectionId?: string,
    pushTarget?: GitPushTarget,
    options?: GitRuntimeOperationOptions
  ) => Promise<GitPullResult>
  syncBranch: (
    worktreeId: string,
    worktreePath: string,
    connectionId?: string,
    pushTarget?: GitPushTarget,
    options?: GitRuntimeOperationOptions & { reviewedPush?: () => Promise<void> }
  ) => Promise<void>
  rebaseFromBase: (
    worktreeId: string,
    worktreePath: string,
    baseRef: string,
    connectionId?: string,
    pushTarget?: GitPushTarget,
    options?: GitRuntimeOperationOptions
  ) => Promise<RebaseFromBaseResult>
  fetchBranch: (
    worktreeId: string,
    worktreePath: string,
    connectionId?: string,
    pushTarget?: GitPushTarget,
    options?: GitRuntimeOperationOptions
  ) => Promise<void>
  gitBranchChangesByWorktree: Record<string, GitBranchChangeEntry[]>
  gitBranchCompareSummaryByWorktree: Record<string, GitBranchCompareSummary | null>
  gitBranchCompareRequestKeyByWorktree: Record<string, string>
  gitBranchCompareRequestStatusHeadByWorktree: Record<string, string | null>
  beginGitBranchCompareRequest: (
    worktreeId: string,
    requestKey: string,
    baseRef: string,
    options?: { preserveExistingSummary?: boolean }
  ) => void
  setGitBranchCompareResult: (
    worktreeId: string,
    requestKey: string,
    result: { summary: GitBranchCompareSummary; entries: GitBranchChangeEntry[] }
  ) => void
  clearGitBranchCompare: (worktreeId: string) => void

  fileSearchStateByWorktree: Record<string, FileSearchWorktreeState>
  updateFileSearchState: (worktreeId: string, updates: Partial<FileSearchWorktreeState>) => void
  consumeFileSearchSeedRequest: (worktreeId: string, seedRequestId: number) => void
  consumeFileSearchFocusRequest: (worktreeId: string, focusRequestId: number) => void
  toggleFileSearchCollapsedFile: (worktreeId: string, filePath: string) => void
  clearFileSearch: (worktreeId: string) => void

  pendingEditorReveal: PendingEditorReveal | null
  setPendingEditorReveal: (reveal: PendingEditorReveal | null) => void
  /** A heading for the next rich or preview render of `fileId`; the line reveal reaches only Monaco. */
  pendingMarkdownAnchor: PendingMarkdownAnchor | null
  setPendingMarkdownAnchor: (pending: PendingMarkdownAnchor) => void
  /** Clear `pending` once a surface used it, unless a newer link already replaced it. */
  consumePendingMarkdownAnchor: (pending: PendingMarkdownAnchor) => void
  pendingEditorFocusRequest: PendingEditorFocusRequest | null
  consumeEditorFocusRequest: (token: number) => void
  /** Focuses the editor tab in front once its content shows, unless something takes the keyboard first. */
  requestFrontEditorFocus: (worktreeId: string, tab: { id: string; entityId: string }) => void

  hydrateEditorSession: (
    session: WorkspaceSessionState,
    options?: WorkspaceSessionHydrationOptions
  ) => void
}

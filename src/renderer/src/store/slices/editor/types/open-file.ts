import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { RecentlyClosedTabPosition } from '../../tabs/recently-closed-tab-position'
import type { EditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import type {
  GitBranchChangeEntry,
  GitBranchCompareSummary,
  GitCommitCompareSummary
} from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { GitHubPRFile } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type {
  BranchCompareSnapshot,
  CombinedDiffAlternate,
  CombinedDiffSkippedConflict,
  CommitCompareSnapshot,
  ConflictReviewState,
  DiffSource,
  OpenCheckRunDetailsState,
  OpenConflictMetadata,
  PullRequestDiffSnapshot
} from '../../../../../../shared/editor/views/editor-tab-view-types'

export type BranchCompareLike = Pick<
  GitBranchCompareSummary,
  'baseRef' | 'baseOid' | 'compareRef' | 'headOid' | 'mergeBase'
>

export type CommitCompareLike = Pick<
  GitCommitCompareSummary,
  'commitOid' | 'parentOid' | 'compareRef' | 'baseRef'
> & {
  subject?: string
  message?: string
}

export type PullRequestFileDiffEntry = Pick<GitHubPRFile, 'path' | 'oldPath' | 'status'> & {
  isBinary?: boolean
}

export type PullRequestDiffContext = {
  provider?: 'github'
  repoId: string
  repoPath: string
  sourceContext?: TaskSourceContext | null
  prNumber: number
  prRepo?: GitHubRepositoryIdentity | null
  baseSha: string
  headSha: string
}

// Check mode before filePath: OpenFile is not a discriminated union and conflict-review paths name roots, not files.
// Snapshot skippedConflicts to keep combined-diff exclusion notices stable across polls.
// Keep combined-branch entries across inactive-workspace switches when compare caches are stale.
export type OpenFile = {
  id: string
  filePath: string
  relativePath: string
  worktreeId: string
  language: string
  isDirty: boolean
  // Why: remote untitled cleanup must target the creating environment even if the user later switches runtime.
  runtimeEnvironmentId?: string | null
  /** SSH target that owns an absolute path outside the worktree. */
  externalSshTargetId?: string
  /** Host grant for a file outside every workspace on `runtimeEnvironmentId`; never persisted. */
  terminalArtifactGrantId?: string
  /** Host provenance captured when the tab opened; mutations reject replacement owners. */
  sourceControlOwnerHostId?: ExecutionHostId
  operationProvenance?: EditorFileOperationProvenance
  /** Why: preview tabs mirror a source file's live draft; storing its ID lets the preview follow unsaved edits without becoming editable. */
  markdownPreviewSourceFileId?: string
  /** Hash fragment to reveal when a preview tab opens from a link (`./guide.md#setup`); kept on tab state so repeat opens can retarget it. */
  markdownPreviewAnchor?: string
  diffSource?: DiffSource
  branchCompare?: BranchCompareSnapshot
  commitCompare?: CommitCompareSnapshot
  pullRequestDiff?: PullRequestDiffSnapshot
  branchOldPath?: string
  stagedInSubmodule?: boolean
  combinedAlternate?: CombinedDiffAlternate
  combinedAreaFilter?: string
  branchEntriesSnapshot?: GitBranchChangeEntry[]
  commitEntriesSnapshot?: GitBranchChangeEntry[]
  // Snapshot uncommitted entries at open or later commits rebuild the diff and lose loaded content/scroll.
  uncommittedEntriesSnapshot?: GitStatusEntry[]
  conflict?: OpenConflictMetadata
  skippedConflicts?: CombinedDiffSkippedConflict[]
  conflictReview?: ConflictReviewState
  isPreview?: boolean
  isUntitled?: boolean
  deleteUntouchedOnClose?: boolean
  /** Transient: true only for newly created blank untitled tabs in this session; never persisted or set on restore. */
  newlyCreatedUntitled?: true
  // Why: external delete/rename of an open file keeps the tab (strikethrough label); 'changed' = rewritten on disk under unsaved edits → changed-on-disk banner (#7265).
  externalMutation?: 'deleted' | 'renamed' | 'changed'
  /** Signature of the disk content this tab's edits are based on; persisted so a restore detects a changed-on-disk conflict before autosave clobbers an agent write. */
  lastKnownDiskSignature?: string
  /** Blocks saves while a restored tab's filesystem authority is being replaced. */
  pendingOwnerMigration?: boolean
  // Transient Orca move echo proof; survives atomic rekey, operationId supersedes prior verifications after re-move.
  pendingSelfMoveEcho?: { operationId: string; targetPath: string }
  /** Why: diff bodies are cached in EditorPanel; bump this on re-select so the panel refetches instead of reusing a stale snapshot. */
  diffContentReloadNonce?: number
  /** Why: bumping refetches clean tabs — the user's manual recovery when a remote watcher misses an external write. */
  fileContentReloadNonce?: number
  /** Why: CI check-details tabs are virtual editor tabs backed by fetched PR check-run metadata, not a file on disk. */
  checkRunDetails?: OpenCheckRunDetailsState
  // Only host-mirrored tabs may be culled on omission; locally opened tabs survive.
  mirroredFromRuntimeSession?: boolean
  /** Its unsaved text came with a project move; gone once that is saved or discarded. */
  fromProjectMove?: true
  // Read-only is orthogonal to mode: logs cannot edit/autosave/rename; persist only true.
  readOnly?: boolean
  /** Transient: paged CSV data must never become an editable buffer. */
  csvPreviewOnly?: boolean
  /** Why: explicit live tail, only meaningful for a read-only local log. */
  liveTail?: boolean
  /** Why: opened read-only from Explorer Host mode outside the workspace; never persisted, so restore cannot replay its path grant. */
  hostBrowse?: boolean
  mode:
    | 'edit'
    | 'diff'
    | 'conflict-review'
    | 'markdown-preview'
    | 'check-details'
    | 'git-graph'
    | 'pull-request'
}

export type MarkdownViewMode = 'source' | 'rich' | 'preview'

// Why: orthogonal to MarkdownViewMode; 'changes' renders diff-vs-HEAD in place of the editor without a separate tab.
export type EditorViewMode = 'edit' | 'changes'

/** Enough state to restore a tab via `openFile` after `closeFile`. */
// Why: omit mirroredFromRuntimeSession so a user-reopened tab isn't treated as host-owned and culled by the next web session sync.
export type ClosedEditorTabSnapshot = Omit<
  OpenFile,
  'id' | 'isDirty' | 'mirroredFromRuntimeSession' | 'newlyCreatedUntitled'
> & {
  reopenId?: string
  position?: RecentlyClosedTabPosition
}

export const MAX_RECENT_CLOSED_EDITOR_TABS = 10

/**
 * How an editor open selects its tab. 'focus' (default) selects it as a user action; 'background'
 * selects it inside its own worktree without stamping its focus time; 'none' only adds it.
 */
export type EditorTabSelection = 'focus' | 'background' | 'none'

export type EditorOpenTargetOptions = {
  placementWorkspaceId?: string
  executionHostId?: ExecutionHostId
  targetGroupId?: string
  preview?: boolean
  runtimeEnvironmentId?: string | null
  forceContentReload?: boolean
}

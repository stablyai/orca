import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import type { CheckRunDetailsTabPatch } from '@/store/slices/editor/checks/check-run-details-tab'
import type {
  CombinedDiffAlternate,
  ConflictReviewEntry,
  ConflictReviewState,
  OpenCheckRunDetailsState
} from '../../../../../../shared/editor/views/editor-tab-view-types'
import type {
  GitBranchChangeEntry,
  GitBranchCompareSummary,
  GitCommitCompareSummary
} from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { WorkspaceVisibleTabType } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  BranchCompareLike,
  ClosedEditorTabSnapshot,
  CommitCompareLike,
  EditorOpenTargetOptions,
  EditorTabSelection,
  OpenFile,
  PullRequestDiffContext,
  PullRequestFileDiffEntry
} from './open-file'
import type { EditorBufferRecords } from '../buffers/editor-buffer-record'
import type {
  EditorBufferKeepRequest,
  EditorBufferKeptRecords
} from '../buffers/editor-buffer-kept'
import type { EditorBufferDetachments, EditorBufferViewIndex } from '../buffers/editor-buffer-views'
import type { StrandedEditorDrafts } from '@/lib/workspace/persistence/stranded-editor-drafts'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import type { EditorOpenLinkIntent, EditorOpenResult } from './editor-open-link-intent'
import type {
  EditorFilePlacement,
  OpenFilePathRekey,
  RekeyOpenFilesResult
} from './open-file-path-rekey'
import type {
  RestoredEditorOwnerMigration,
  RestoredEditorOwnerResult
} from './restored-editor-owner'

export type OpenFileOptions = {
  placementWorkspaceId?: string
  executionHostId?: ExecutionHostId
  preview?: boolean
  targetGroupId?: string
  recordReplacedPreview?: boolean
  suppressActiveRuntimeFallback?: boolean
  forceContentReload?: boolean
  /** Orca just created this file, so text kept from an earlier file at its path is not its own. */
  newlyCreated?: boolean
  focusEditor?: boolean
  reopenId?: string
  selection?: EditorTabSelection
  /** Navigation should skip a reveal if a delayed open lost the active selection. */
  requireSelectionForResult?: boolean
  /** Wait for the layout owner to confirm the view before returning a file id. */
  requireShownForResult?: boolean
  /** Where in its group a reopened tab goes back to, when the open makes a new tab. */
  groupIndex?: number
}

export type EditorFilesSlice = {
  openFiles: OpenFile[]
  /** Buffer state per record (file identity, or tab id for views that never share); views mirror it. */
  editorBuffers: EditorBufferRecords
  /** View id → record id; maintained with `openFiles` by the record middleware. */
  editorBufferIdOf: EditorBufferViewIndex['editorBufferIdOf']
  /** Record id → view ids; maintained with `openFiles` by the record middleware. */
  editorBufferViews: EditorBufferViewIndex['editorBufferViews']
  /** Views kept off the record their identity names (divergent dirty drafts, retired hosts). */
  editorBufferDetached: EditorBufferDetachments
  /** Dirty records whose last view closed without a prompt, by record id; reopening joins them. */
  editorBufferKept: EditorBufferKeptRecords
  /** Write-only: a closing write asks to keep its views' dirty records; never stored. */
  editorBufferKeepRequest?: EditorBufferKeepRequest
  /** Drops the kept records a removal notice left behind (the notice went away). */
  releaseKeptEditorBuffers: (notice: number) => void
  /** A write landed `content` for kept records of `viewIds`: drop one it saved, else move its baseline. */
  settleKeptEditorBuffers: (viewIds: readonly string[], content: string, signature: string) => void
  /** Unsaved drafts of workspaces gone at startup; kept until a live untitled tab holds them. */
  strandedEditorDrafts: StrandedEditorDrafts
  /** Forget stranded drafts whose text a recovered tab now holds. */
  settleRecoveredStrandedEditorDrafts: (recovered: ReadonlySet<PersistedOpenFile>) => void
  /** Bumped when runtime revisions change, so the record middleware re-resolves identities. */
  editorBufferIdentityRevision: number
  /** Re-resolves every view's file identity after a change the store can't see (revisions). */
  reconcileEditorBufferIdentities: () => void
  /** Keeps views on retired environments off every other record, with their drafts. */
  detachRetiredEditorBuffers: (environmentIds: readonly string[]) => void
  activeFileId: string | null
  activeFileIdByWorktree: Record<string, string | null>
  activeTabTypeByWorktree: Record<string, WorkspaceVisibleTabType>
  activeTabType: WorkspaceVisibleTabType
  setActiveTabType: (type: WorkspaceVisibleTabType, worktreeId: string | null) => void
  /** Opens synchronously unless local file identity needs verification. */
  openFile: (
    file: Omit<OpenFile, 'id' | 'isDirty'>,
    options?: OpenFileOptions,
    isCurrentRequest?: () => boolean
  ) => string | Promise<string | undefined>
  /** Open captured link intent; null on refusal, undefined once a newer open superseded it. onShown receives actual view after drawing, which requires main's frame, or the file's id when another window shows it. */
  openFileForLink: (
    file: Omit<OpenFile, 'id' | 'isDirty'>,
    options: Omit<OpenFileOptions, 'targetGroupId' | 'focusEditor' | 'selection'> | undefined,
    intent: EditorOpenLinkIntent | null,
    onShown?: (result: EditorOpenResult | null, fileIdElsewhere?: string) => void,
    isCurrentRequest?: () => boolean
  ) => EditorOpenResult | null | Promise<EditorOpenResult | null | undefined>
  openNewMarkdownInActiveWorkspace: (
    groupId: string,
    options?: { isCurrentRequest: () => boolean }
  ) => Promise<boolean>
  acquireEditorFileOperationProvenance: (
    file: OpenFile,
    selected?: OpenFile['operationProvenance']
  ) => OpenFile & {
    operationProvenance: NonNullable<OpenFile['operationProvenance']>
  }
  /** Creates a plugin's new-file type at the active workspace root and opens it. */
  openNewPluginFileInActiveWorkspace: (
    newFile: { pluginKey: string; id: string; title: string; extension: string },
    groupId?: string
  ) => Promise<void>
  /** Opens an empty `untitled<extension>` at the active workspace root. */
  openBlankFileInActiveWorkspace: (extension: string) => Promise<void>
  // Why: sequences openFile/setMarkdownViewMode/reveal around an async Monaco remount.
  activateMarkdownLink: (
    rawHref: string | undefined,
    ctx: {
      sourceFilePath: string
      worktreeId: string
      worktreeRoot: string | null
      runtimeEnvironmentId?: string | null
      sourceOwner?: HttpLinkSourceOwner
    }
  ) => Promise<void>
  openMarkdownPreview: (
    file: Pick<
      OpenFile,
      | 'filePath'
      | 'relativePath'
      | 'worktreeId'
      | 'language'
      | 'runtimeEnvironmentId'
      | 'externalSshTargetId'
    > &
      Partial<Pick<OpenFile, 'terminalArtifactGrantId' | 'readOnly' | 'operationProvenance'>>,
    options?: {
      anchor?: string | null
      targetGroupId?: string
      sourceFileId?: string
      placementWorkspaceId?: string
      /** A link's captured intent: placed beside its source like an editor link open; refused opens nothing. */
      linkIntent?: EditorOpenLinkIntent | null
      focusEditor?: boolean
    }
  ) => boolean
  makePreviewFilePermanent: (fileId: string, tabId?: string) => void
  pinFile: (fileId: string, tabId?: string) => void
  /**
   * captureRecentlyClosed false keeps a cleanup close out of the reopen stack; keepEditorBuffer
   * keeps a no-prompt removal's dirty record past the close.
   */
  closeFile: (
    fileId: string,
    opts?: {
      captureRecentlyClosed?: boolean
      keepEditorBuffer?: EditorBufferKeepRequest
      placementWorkspaceId?: string
      discardUnsavedDraft?: boolean
      /** The file is gone from this path, so a remote host need not refuse the pin. */
      pinConfirmed?: boolean
      /** Drops this window's record only: another window still shows the file. */
      recordOnly?: boolean
    }
  ) => void
  closeAllFiles: () => void
  /** Most recently closed editor tabs per worktree (for Cmd/Ctrl+Shift+T). */
  recentlyClosedEditorTabsByWorktree: Record<string, ClosedEditorTabSnapshot[]>
  /** Reopens the newest, or the one given. */
  reopenClosedEditorTab: (worktreeId: string, closed?: ClosedEditorTabSnapshot) => boolean
  /** Activation uses the file's workspace unless a target is supplied; global selection
   *  moves only when that workspace is active. */
  setActiveFile: (
    fileId: string,
    targetWorktreeId?: string,
    opts?: { preservePreview?: boolean; recordFocus?: boolean }
  ) => void
  /** `written`: a save made disk match, so even a read-only view may mark its record clean. */
  markFileDirty: (fileId: string, dirty: boolean, opts?: { written?: boolean }) => void
  setExternalMutation: (fileId: string, mutation: 'deleted' | 'renamed' | 'changed' | null) => void
  /** `undefined` un-records a baseline a failed operation stamped provisionally. */
  setLastKnownDiskSignature: (fileId: string, signature: string | undefined) => void
  /** Host grant for a file outside every workspace; grants lapse, so reads and saves renew them. */
  setTerminalArtifactGrant: (fileId: string, grantId: string) => void
  clearSelfMoveEcho: (fileId: string) => void
  /** Atomically migrate path/ID-keyed editor state without close/reopen; stale/colliding moves leave state unchanged. */
  rekeyOpenFilesForPathChange: (args: {
    rekeys: readonly OpenFilePathRekey[]
    /** When set, dirty autosave-capable destinations get move-echo provenance + a synchronous autosave gate so the watcher can content-verify the echo. */
    moveOperationId?: string
    /** Set by the window that renames; absent when this one follows another's rename. */
    renamedInOtherWindows?: readonly EditorFilePlacement[]
  }) => RekeyOpenFilesResult
  setRestoredEditorOwnerMigrationPending: (fileId: string, pending: boolean) => boolean
  reparentRestoredEditorFileOwner: (args: RestoredEditorOwnerMigration) => RestoredEditorOwnerResult
  clearUntitled: (fileId: string) => void
  openDiff: (
    worktreeId: string,
    filePath: string,
    relativePath: string,
    language: string,
    staged: boolean,
    options?: EditorOpenTargetOptions & {
      selection?: EditorTabSelection
      oldPath?: string
      stagedInSubmodule?: boolean
    }
  ) => void
  openBranchDiff: (
    worktreeId: string,
    worktreePath: string,
    entry: GitBranchChangeEntry,
    compare: BranchCompareLike,
    language: string,
    options?: EditorOpenTargetOptions
  ) => void
  openCommitDiff: (
    worktreeId: string,
    worktreePath: string,
    entry: GitBranchChangeEntry,
    compare: CommitCompareLike,
    language: string,
    options?: EditorOpenTargetOptions
  ) => void
  openPullRequestFileDiff: (
    worktreeId: string,
    worktreePath: string,
    entry: PullRequestFileDiffEntry,
    pullRequest: PullRequestDiffContext,
    language: string,
    options?: EditorOpenTargetOptions
  ) => void
  openAllDiffs: (
    worktreeId: string,
    worktreePath: string,
    alternate?: CombinedDiffAlternate,
    areaFilter?: string,
    entriesSnapshot?: GitStatusEntry[],
    options?: EditorOpenTargetOptions & {
      /** Only uncommitted changes, in their own tab ("Uncommitted Changes"). */
      uncommittedOnly?: boolean
      /** Uncommitted + branch; falls back to uncommittedOnly when branch compare is not ready. */
      wholeScope?: boolean
    }
  ) => void
  openConflictFile: (
    worktreeId: string,
    worktreePath: string,
    entry: GitStatusEntry,
    language: string,
    options?: EditorOpenTargetOptions
  ) => void
  openConflictReviewFile: (
    reviewFileId: string,
    worktreeId: string,
    worktreePath: string,
    entry: GitStatusEntry,
    language: string
  ) => void
  openConflictReview: (
    worktreeId: string,
    worktreePath: string,
    entries: ConflictReviewEntry[],
    source: ConflictReviewState['source'],
    options?: EditorOpenTargetOptions
  ) => void
  openCheckRunDetails: (
    worktreeId: string,
    contextKey: string,
    check: OpenCheckRunDetailsState['check'],
    state: CheckRunDetailsTabPatch
  ) => void
  patchOpenCheckRunDetails: (
    worktreeId: string,
    contextKey: string,
    check: OpenCheckRunDetailsState['check'],
    state: CheckRunDetailsTabPatch
  ) => void
  /** `wakeWslDistro`: the tab's Refresh, a user act that may start a stopped WSL distro. */
  reloadOpenCheckRunDetailsTab: (
    fileId: string,
    options?: { wakeWslDistro?: boolean }
  ) => Promise<void>
  openBranchAllDiffs: (
    worktreeId: string,
    worktreePath: string,
    compare: GitBranchCompareSummary,
    alternate?: CombinedDiffAlternate,
    options?: EditorOpenTargetOptions
  ) => void
  openCommitAllDiffs: (
    worktreeId: string,
    worktreePath: string,
    compare: GitCommitCompareSummary,
    entries: GitBranchChangeEntry[],
    subject?: string,
    message?: string,
    options?: EditorOpenTargetOptions
  ) => void
}

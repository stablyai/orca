import type { DiffCommentBaseMutation } from '#shared/file-review/diff-comment-mutation'
import type {
  FolderWorkspaceCreateInput,
  FolderWorkspaceCreateResult
} from '#shared/folder-workspaces/folder-workspace-create'
import type { ConfirmedDraft } from '#shared/workspace-session/confirmed-drafts'
import type { WorktreeUnreadChange } from '#shared/worktree/metadata/worktree-unread-change'
import type { WorktreeDiffCommentsChange } from '#shared/worktree/metadata/worktree-diff-comments-change'
import type { WorkspaceMetadataSet } from '#shared/worktree/metadata/workspace-metadata-set'
import type { SparsePresetFailure } from '#shared/worktree/creation/sparse-preset-failure'
import type {
  ForgetRemovedWorktreesForExecutionHostArgs,
  ForgetRemovedWorktreesForExecutionHostResult,
  HostQualifiedDetectedWorktreeResult,
  HostQualifiedKnownWorktreeResult,
  LegacyDetectedWorktreeRequest,
  ListDetectedWorktreesArgs,
  ListKnownWorktreesForExecutionHostArgs,
  ListKnownWorktreesForExecutionHostsArgs,
  ProviderRequestId
} from '#shared/worktree/catalog/detected-worktree-provider-contract'
import type { NestedWorktreeRemovalApproval } from '#shared/worktree/removal/nested-removal'
import type {
  ArchiveHookOverride,
  ArchiveHookSkipped
} from '#shared/worktree/removal/archive-hook-removal-gate'
import type { WorktreeRemovalRefusedReply } from '#shared/worktree/removal/structured-session-teardown-refusal'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type {
  BranchAutoRenameAttemptEvent,
  BranchAutoRenameRetryAvailability,
  BranchAutoRenameDismissResult,
  BranchAutoRenameRetryResult
} from '#shared/worktree/branch-auto-rename-attempt'
import type {
  WorkspaceSleepOutcome,
  WorkspaceSleepRequest
} from '#shared/workspace/lifecycle/workspace-sleep'
import type { RetiredNameRegistry } from '#shared/worktree/naming/retired-name-registry'
import type {
  FolderWorkspacePathStatus,
  FolderWorkspacePathStatusRequest
} from '#shared/folder-workspaces/folder-workspace-path-status'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type {
  WorktreeBaseStatusEvent,
  WorktreeRemoteBranchConflictEvent
} from '#shared/worktree/base-refs/base-ref-drift-types'
import type {
  AdoptProvisionedRootArgs,
  CreateWorktreeArgs,
  CreateWorktreeProgressEvent,
  CreateWorktreeResult,
  ForceDeleteWorktreeBranchReply,
  RemoveWorktreeResult,
  RunApprovedWorktreeSetupArgs,
  RunApprovedWorktreeSetupResult,
  RunSetupBeforeChatArgs,
  SparsePreset
} from '#shared/worktree/create-types'
import type { WorkspaceLineage, WorktreeLineage } from '#shared/worktree/lineage-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type {
  DetectedWorktreeListResult,
  GitHubPrStartPoint,
  GitLabMrStartPoint,
  GitStatusMetadataChangedEvent,
  GitWorktreeInfo,
  Worktree,
  WorktreeHeadIdentity
} from '#shared/worktree/types'

export type WorktreeApi = {
  /** Retired names prevent path reuse; fully spent tiers are compacted into a watermark. */
  listRetiredNames: (args: { repoId: string }) => Promise<RetiredNameRegistry>
  listDetected: {
    (
      args: ListDetectedWorktreesArgs
    ): Promise<HostQualifiedDetectedWorktreeResult | DetectedWorktreeListResult>
    (args: LegacyDetectedWorktreeRequest): Promise<DetectedWorktreeListResult>
  }
  /** These local projects as last listed, without a scan; absent where the window has no main. */
  listKnownLocal?: (args: { repoIds: string[] }) => Promise<DetectedWorktreeListResult[]>
  listKnownForExecutionHost?: (
    args: ListKnownWorktreesForExecutionHostArgs
  ) => Promise<HostQualifiedKnownWorktreeResult>
  listKnownForExecutionHosts?: (
    args: ListKnownWorktreesForExecutionHostsArgs
  ) => Promise<HostQualifiedKnownWorktreeResult[]>
  /** Retire metadata only after an authoritative scan proves the workspace is gone. */
  forgetRemovedForExecutionHost?: (
    args: ForgetRemovedWorktreesForExecutionHostArgs
  ) => Promise<ForgetRemovedWorktreesForExecutionHostResult>
  cancelListDetected?: (args: { providerRequestId: ProviderRequestId }) => Promise<void>
  /** User act: scan a local repo inside its WSL distro's user-act scope, which may start it. */
  scanStartingWslDistro?: (args: { repoId: string }) => Promise<void>
  create: (args: CreateWorktreeArgs) => Promise<CreateWorktreeResult>
  adoptProvisionedRoot: (args: AdoptProvisionedRootArgs) => Promise<CreateWorktreeResult>
  /** Absent on clients whose host cannot run an existing worktree's approved setup. */
  runApprovedSetup?: (args: RunApprovedWorktreeSetupArgs) => Promise<RunApprovedWorktreeSetupResult>
  /** Absent in the web client, whose hosts run Setup themselves. */
  runSetupBeforeChat?: (args: RunSetupBeforeChatArgs) => Promise<{ started: boolean }>
  /** Local creates report progress by creationId; remote/runtime creates emit nothing. */
  onCreateProgress: (callback: (data: CreateWorktreeProgressEvent) => void) => () => void
  prefetchCreateBase: (args: { repoId: string; baseBranch?: string }) => Promise<void>
  resolvePrBase: (args: {
    repoId: string
    prNumber: number
    headRefName?: string
    baseRefName?: string
    isCrossRepository?: boolean
    /** The user creating or launching from the PR: it may start a stopped WSL distro. */
    wakeWslDistro?: boolean
  }) => Promise<GitHubPrStartPoint | { error: string }>
  /** Same-project MRs return a remote branch; forks fetch the MR head ref and return its SHA. */
  resolveMrBase: (args: {
    repoId: string
    mrIid: number
    sourceBranch?: string
    targetBranch?: string
    isCrossRepository?: boolean
    /** The user creating from the MR: it may start a stopped WSL distro. */
    wakeWslDistro?: boolean
  }) => Promise<GitLabMrStartPoint | { error: string }>
  previewNestedRemoval?: (args: {
    worktreeId: string
    hostId?: ExecutionHostId
  }) => Promise<GitWorktreeInfo[]>
  sleep: (request: WorkspaceSleepRequest) => Promise<WorkspaceSleepOutcome[]>
  sleepReopened: (worktreeId: string) => Promise<void>
  /** True once running, so the renderer's subsequent spawn reattaches. */
  resumeSleptPane: (
    pane: { worktreeId: string; tabId: string; leafId: string; passive?: true },
    automatic?: boolean
  ) => Promise<boolean | 'removing'>
  /** Drops main's sleeping records, keeping any whose tab still exists. */
  retireStrandedSleepRecords: (args: { worktreeId: string; paneKeys: string[] }) => Promise<void>
  remove: (args: {
    worktreeId: string
    hostId?: ExecutionHostId
    force?: boolean
    approvedNestedWorktrees?: NestedWorktreeRemovalApproval[]
    // Only explicit Force Delete waives PTY-stop proof; force merely skips dirty-file prompts.
    allowUnverifiedPtyStop?: boolean
    skipArchive?: boolean
    // Hash of the shared archive script the user approved; any other content is refused.
    approvedArchiveHash?: string
    // The checkout the person was shown (null: no id, not checked); any other is refused.
    shownCheckoutId?: string | null
    // Waives a failed hook, unlike skipArchive; force does not imply this approval.
    allowFailedArchiveHook?: boolean
    snapshotPruneBatchId?: string
    requireMissingCheckout?: boolean
  }) => Promise<RemoveWorktreeResult | WorktreeRemovalRefusedReply>
  // Forget local metadata without remote Git/FS work, even when the SSH host is unavailable.
  forgetLocal: (args: {
    worktreeId: string
    hostId?: ExecutionHostId
    snapshotPruneBatchId?: string
  }) => Promise<RemoveWorktreeResult>
  forceDeletePreservedBranch: (
    args: {
      worktreeId: string
      branchName: string
      expectedHead: string
      supportsBranchRecovery?: true
      hostId?: ExecutionHostId
      runtimeOwner?: { runtimeId: string; cleanupId?: string }
    },
    beforeSend?: () => void
  ) => Promise<ForceDeleteWorktreeBranchReply>
  updateMeta: (args: {
    worktreeId: string
    executionHostId?: ExecutionHostId
    updates: Partial<WorktreeMeta> & DiffCommentBaseMutation
  }) => Promise<Worktree | null>
  listLineage: (args?: { sinceRevision?: string }) => Promise<{
    unchanged?: boolean
    revision?: string
    lineage?: Record<string, WorktreeLineage>
    workspaceLineage?: Record<string, WorkspaceLineage>
    /** Read through validCrossStoreLineage; older hosts omit it. */
    crossStoreLineage?: Record<string, unknown>
    /** This store's identity, which other stores' records name; absent when unknown. */
    installationId?: string
  }>
  updateLineage: (args: {
    worktreeId: string
    parentWorktreeId?: string
    noParent?: boolean
    /** Apply only while the current parent is this workspace key. */
    ifParentWorkspace?: string
  }) => Promise<{ lineage: WorktreeLineage | null; workspaceLineage?: WorkspaceLineage | null }>
  persistSortOrder: (args: { orderedIds: string[]; hostIds?: string[] }) => Promise<void>
  /** Last failure output; memory-only, cleared on restart or when the failure clears. */
  getBranchRenameFailureOutput: (args: { worktreeId: string }) => Promise<string | null>
  /** This app's own workspaces; paired-server workspaces go through the runtime's worktree.autoName methods. */
  getBranchAutoRenameRetryAvailability: (args: {
    worktreeId: string
    executionHostId?: ExecutionHostId
  }) => Promise<BranchAutoRenameRetryAvailability>
  retryBranchAutoRename: (args: {
    worktreeId: string
    executionHostId?: ExecutionHostId
  }) => Promise<BranchAutoRenameRetryResult>
  /** Keeps the current name: clears the error and stops automatic attempts, persisted. */
  dismissBranchAutoRename: (args: {
    worktreeId: string
    executionHostId?: ExecutionHostId
  }) => Promise<BranchAutoRenameDismissResult>
  /** Resolves when that running attempt finishes; null when it already had. */
  waitBranchAutoRenameAttempt: (args: {
    worktreeId: string
    executionHostId?: ExecutionHostId
    attemptId: number
  }) => Promise<BranchAutoRenameRetryResult | null>
  onBranchAutoRenameAttempt: (callback: (event: BranchAutoRenameAttemptEvent) => void) => () => void
  onChanged: (callback: (data: { repoId: string }) => void) => () => void
  onGitStatusMetadataChanged: (
    callback: (data: GitStatusMetadataChangedEvent) => void
  ) => () => void
  onHeadIdentitiesChanged: (
    callback: (data: { repoId: string; identities: WorktreeHeadIdentity[] }) => void
  ) => () => void
  onMetadataSet?: (callback: (set: WorkspaceMetadataSet) => void) => () => void
  onUnreadChanged?: (callback: (change: WorktreeUnreadChange) => void) => () => void
  onDiffCommentsChanged?: (callback: (change: WorktreeDiffCommentsChange) => void) => () => void
  onBaseStatus: (callback: (data: WorktreeBaseStatusEvent) => void) => () => void
  onRemoteBranchConflict: (
    callback: (data: WorktreeRemoteBranchConflictEvent) => void
  ) => () => void
}

export type FolderWorkspacesApi = {
  list: () => Promise<FolderWorkspace[]>
  get: (args: { folderWorkspaceId: string }) => Promise<FolderWorkspace | null>
  getPathStatus: (args: FolderWorkspacePathStatusRequest) => Promise<FolderWorkspacePathStatus>
  create: (args: FolderWorkspaceCreateInput) => Promise<FolderWorkspaceCreateResult>
  update: (args: {
    folderWorkspaceId: string
    updates: Partial<
      Pick<
        FolderWorkspace,
        | 'name'
        | 'folderPath'
        | 'linkedTask'
        | 'comment'
        | 'isArchived'
        | 'isUnread'
        | 'isPinned'
        | 'sortOrder'
        | 'manualOrder'
        | 'workspaceStatus'
        | 'createdWithAgent'
        | 'pendingFirstAgentMessageRename'
        | 'firstAgentMessageRenameError'
        | 'lastActivityAt'
        | 'diffComments'
      >
    > &
      DiffCommentBaseMutation
  }) => Promise<FolderWorkspace | null>
  delete: (args: {
    folderWorkspaceId: string
    runHooks?: boolean
    approvedArchiveHash?: string
    allowFailedArchiveHook?: boolean
    deletingGroupId?: string
    /** Unsaved texts the user confirmed discarding; main refuses while it holds any other. */
    confirmedDrafts?: readonly ConfirmedDraft[]
  }) => Promise<
    | boolean
    | {
        deleted: boolean
        archiveHookOverride?: ArchiveHookOverride
        archiveHookSkipped?: ArchiveHookSkipped
      }
  >
}

export type SparsePresetsApi = {
  list: (args: { repoId: string }) => Promise<SparsePreset[]>
  save: (args: {
    repoId: string
    id?: string
    name: string
    directories: string[]
  }) => Promise<SparsePreset | SparsePresetFailure>
  remove: (args: { repoId: string; presetId: string }) => Promise<void>
  onChanged: (callback: (data: { repoId: string }) => void) => () => void
}

import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type {
  ProjectMembershipInput,
  WorkspaceMembershipRoots
} from '#shared/window-ownership/project-membership-roots'
import type {
  PersistedOwnershipWindowRecord,
  RestoreCatalogSnapshot
} from '#shared/window-ownership/window-claim-restore'
import type {
  WindowClaim,
  WindowOwnershipPayload,
  WindowOwnershipSnapshot,
  WindowWorkspaceRef,
  WorkspaceIdentity
} from '#shared/window-ownership/window-claims'
import type { LayoutClientVisibility } from '#shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type {
  LayoutApplyReply,
  LayoutCommandResult
} from '#shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { WorkspaceLayout } from '#shared/workspace-layout/workspace-layout-model'
import type { MainHeldPtyInputSegment } from '../terminal/pty/pty-window-holder-bridge'
import type { ReportedEditorFile } from '#shared/workspace-layout/workspace-layout-reported-view'
import type {
  OtherWindowTabOverview,
  OwnershipMoveFailedNotice,
  OwnershipMovedNotice,
  OwnershipReleaseRequest,
  WindowDropPoint,
  WindowBoundsRect
} from '#shared/window-ownership/window-ownership-contracts'

export type MainOwnershipReleaseResponse = {
  readonly transferId: string
  readonly heldInput: Readonly<Record<string, readonly MainHeldPtyInputSegment[]>>
  readonly flushIncomplete?: boolean
}

export type OpenOwnedWindowRequest = {
  readonly kind: 'project' | 'bot' | 'workspace' | 'tab'
  readonly windowKey: string
  readonly primaryClaim: WindowClaim
  /** Full claim list for multi-claim windows so initial titles include the +N suffix. */
  readonly claims?: readonly WindowClaim[]
  readonly dropPoint?: WindowDropPoint
  readonly bounds?: WindowBoundsRect | null
}

/** Window operations supplied by the desktop adapter; headless hosts provide no-op ports. */
export type WindowOwnershipWindowPort = {
  isLive(windowKey: string): boolean
  isCrashed?(windowKey: string): boolean
  getRendererId?(windowKey: string): number | null
  isReady(windowKey: string): boolean
  isFocused?(windowKey: string): boolean
  openMainWindow?(options?: { readonly inBackground?: boolean }): Promise<boolean> | boolean
  translateLabel?(key: 'mainWindow' | 'floatingTerminal'): string
  formatClaimsOverflow?(count: number): string
  openWindow(request: OpenOwnedWindowRequest): Promise<boolean> | boolean
  waitUntilReady(windowKey: string, timeoutMs: number): Promise<boolean>
  destroyWindow(windowKey: string): void
  closeWindow(windowKey: string): void
  focusWindow(windowKey: string, mode: 'focus' | 'show-inactive'): boolean
  selectWorkspace?(
    windowKey: string,
    ref: WindowWorkspaceRef,
    options?: {
      readonly providesInitialSurface?: boolean
      readonly tabId?: string
      readonly leafId?: string
    }
  ): void
  requestRelease(
    windowKey: string,
    request: OwnershipReleaseRequest,
    timeoutMs: number
  ): Promise<MainOwnershipReleaseResponse | null>
  notifyReleaseAborted(windowKey: string, transferId: string): void
  broadcastChanged(snapshot: WindowOwnershipSnapshot): void
  /** Every workspace a running move holds; only a host in another process needs telling. */
  sendTransfersChanged?(workspaces: readonly WorkspaceIdentity[]): void
  sendMoved(windowKey: string, notice: OwnershipMovedNotice): void
  sendMoveFailed(windowKey: string, notice: OwnershipMoveFailedNotice): void
  getBounds(windowKey: string): WindowBoundsRect | null
  getWindowId?(windowKey: string): number | null
  listRegisteredWindowKeys(): readonly string[]
}

/** PTY holder operations supplied by the desktop adapter. */
export type WindowOwnershipPtyPort = {
  /** Move a PTY to targetWindowKey ('main' or UUID); returns false if a required live target is gone. */
  movePtyToWindow(
    ptyId: string,
    targetWindowKey: string,
    heldInput?: readonly MainHeldPtyInputSegment[]
  ): boolean
  /** Bind a newly minted/adopted PTY to its current owner window. */
  bindPtyToWindow(ptyId: string, ownerWindowKey: string): void
  /** Clear explicit holder on PTY exit. */
  clearPtyHolder(ptyId: string): void
  /** Called once restored window ownership (including any project rows) has settled. */
  onOwnersSettled?(): void
}

/** Layout stream port for synchronous atomic publication of ownership changes. */
export type WindowOwnershipLayoutPort = {
  publishOwnerChange(workspaces: readonly WorkspaceIdentity[]): void
  /** Main's current layout of one workspace; undefined when none is loaded. */
  readWorkspace?(ws: WorkspaceIdentity): WorkspaceLayout | undefined
  /** Whether a paired server is too old for main to read or move its layouts. */
  isOutdatedHost?(hostId: ExecutionHostId): boolean
  /** The group in front in the window that owns the workspace, as it last saved it. */
  activeGroupOfOwner?(ws: WorkspaceIdentity): string | null | undefined
  /** The tab a group shows, as its window last saved it. */
  activeTabOfGroup?(ws: WorkspaceIdentity, groupId: string): string | null | undefined
  /** The pane with the caret in a terminal tab, as its window last saved it. */
  activePaneOfTab?(ws: WorkspaceIdentity, entityId: string): string | null | undefined
  /** A tab's label as main's layout knows it (its custom title, else its content's). */
  tabLabel?(ws: WorkspaceIdentity, tabId: string): string | null
  /** Every tab of one split workspace for Cmd+J's cross-window overview. */
  readWorkspaceTabOverview?(
    ws: WorkspaceIdentity,
    options?: {
      /** The caller named this workspace, so it wants this host's tabs even when windows draw another's. */
      readonly isNamed?: boolean
      /** `shownAs` reads the window that shows the group under that identity instead of `ws`. */
      readonly reportedEditorFilesForGroup?: (
        groupId: string,
        shownAs?: WorkspaceIdentity
      ) => Readonly<Record<string, ReportedEditorFile>> | undefined
    }
  ): readonly Omit<OtherWindowTabOverview, 'windowKey'>[]
  reportedEditorFiles?(
    workspaceKey: string,
    windowId: number
  ): Readonly<Record<string, ReportedEditorFile>> | undefined
  /** True when the workspace's host layout is loaded, so a missing workspace is gone, not unloaded. */
  hasLayoutPartition?(ws: WorkspaceIdentity): boolean
  /**
   * Apply one layout command and run `commit` synchronously inside the same write, after the model
   * changed and before main publishes the frame, so claims, holders and layout change in one task.
   */
  applyInCommit?(
    ws: WorkspaceIdentity,
    command: Exclude<WindowLayoutCommand, { type: 'renameTabs' }>,
    /** Returns false to veto the write (the ownership commit failed). */
    commit: (result: LayoutCommandResult, workspace: WorkspaceLayout | undefined) => boolean,
    visibility?: LayoutClientVisibility
  ): Promise<LayoutApplyReply>
}

/** Persistence port backed by AppWindowListCoordinator. */
export type WindowOwnershipPersistencePort = {
  setWindowPayload(
    windowKey: string,
    payload: WindowOwnershipPayload,
    options?: { parentWindowKey?: string; kind?: 'project' | 'bot' | 'workspace' | 'tab' }
  ): void
  clearWindowPayload(windowKey: string): void
}

/** Catalog and membership facts supplied by OrcaRuntimeService. */
export type WindowMembershipInput = ProjectMembershipInput & {
  readonly initialRowsAvailable?: boolean
  readonly isListed?: (workspace: WorkspaceIdentity) => boolean
  readonly unavailableWorktrees?: ReadonlySet<WorkspaceIdentity>
  /** Workspaces a paired server's layouts name; main may have no rows for them. */
  readonly listServerWorkspaces?: () => readonly WindowWorkspaceRef[]
}

export type WindowOwnershipCatalogPort = {
  getMembershipInput(): WindowMembershipInput
  getRestoreCatalogSnapshot(): RestoreCatalogSnapshot
  hasProject(hostId: ExecutionHostId, repoId: string): boolean
  hasBot?(hostId: ExecutionHostId, homeWorkspaceKey: string, botId: string): boolean
  isBotHome?(hostId: ExecutionHostId, workspaceKey: string): boolean
  findWorkspaceRow(
    hostId: ExecutionHostId,
    workspaceKey: string
  ): {
    readonly exists: boolean
    readonly isArchived: boolean
    readonly instanceId?: string
    readonly isFolder?: boolean
    readonly isFloating?: boolean
  }
  /** Optional per-pass row lookup builder so batch validation builds the catalog once. */
  createWorkspaceRowLookup?(): WindowOwnershipCatalogPort['findWorkspaceRow']
  getMainActiveWorkspace(): WindowWorkspaceRef | null
  getMainActiveRepoId(): string | null
  describeClaimTitle?(
    claim: WindowClaim,
    options?: { readonly floatingTerminalLabel?: string }
  ): string | null
  describeClaimTitles?(
    claims: readonly WindowClaim[],
    options?: { readonly floatingTerminalLabel?: string }
  ): readonly (string | null)[]
  /** Await initial worktree rows when restoring a project window before the first scan completes. */
  waitForInitialRows?: () => Promise<void>
  /** True when a tab is a bot's locked Home tab and must not pop out into a tab window. */
  isBotHomeTab?(
    hostId: ExecutionHostId,
    workspaceKey: string,
    tab: { readonly kind: string; readonly entityId: string }
  ): boolean
}

export type WindowOwnershipPorts = {
  windows: WindowOwnershipWindowPort
  ptys: WindowOwnershipPtyPort
  layout: WindowOwnershipLayoutPort
  persistence: WindowOwnershipPersistencePort
  catalog: WindowOwnershipCatalogPort
}

export type PersistedRestoreSource = Promise<readonly PersistedOwnershipWindowRecord[]>

export type ProjectRootLookup = WorkspaceMembershipRoots

export const TARGET_READY_TIMEOUT_MS = 10_000
export const QUIESCE_RELEASE_TIMEOUT_MS = 1_000
export const INITIAL_ROWS_WAIT_TIMEOUT_MS = 300

export type WindowOwnershipServiceOptions = {
  readonly targetReadyTimeoutMs?: number
  readonly quiesceTimeoutMs?: number
  readonly initialRowsWaitTimeoutMs?: number
  readonly onQuitAborted?: () => void
}

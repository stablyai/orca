import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  ProjectMembershipInput,
  ProjectRef
} from '../../../shared/window-ownership/project-membership-roots'
import type {
  PersistedOwnershipWindowRecord,
  RestoreCatalogSnapshot
} from '../../../shared/window-ownership/window-claim-restore'
import type {
  WindowClaim,
  WindowOwnershipPayload,
  WindowOwnershipSnapshot,
  WindowWorkspaceRef,
  WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type {
  OwnershipMoveFailedNotice,
  OwnershipMovedNotice,
  OwnershipReleaseRequest,
  OwnershipReleaseResponse,
  OwnershipTransferredEditorDraft,
  WindowBoundsRect
} from '../../../shared/window-ownership/window-ownership-contracts'

export type OpenOwnedWindowRequest = {
  readonly kind: 'project' | 'workspace'
  readonly windowKey: string
  readonly primaryClaim: WindowClaim
  readonly bounds?: WindowBoundsRect | null
}

/** Window operations supplied by the desktop adapter; headless hosts provide no-op ports. */
export type WindowOwnershipWindowPort = {
  isLive(windowKey: string): boolean
  isReady(windowKey: string): boolean
  isFocused?(windowKey: string): boolean
  openMainWindow?(): Promise<boolean> | boolean
  translateLabel?(key: 'mainWindow' | 'floatingTerminal'): string
  openWindow(request: OpenOwnedWindowRequest): Promise<boolean> | boolean
  waitUntilReady(windowKey: string, timeoutMs: number): Promise<boolean>
  destroyWindow(windowKey: string): void
  closeWindow(windowKey: string): void
  focusWindow(windowKey: string, mode: 'focus' | 'show-inactive'): boolean
  requestRelease(
    windowKey: string,
    request: OwnershipReleaseRequest,
    timeoutMs: number
  ): Promise<OwnershipReleaseResponse | null>
  notifyReleaseAborted(windowKey: string, transferId: string): void
  broadcastChanged(snapshot: WindowOwnershipSnapshot): void
  sendMoved(windowKey: string, notice: OwnershipMovedNotice): void
  sendMoveFailed(windowKey: string, notice: OwnershipMoveFailedNotice): void
  getBounds(windowKey: string): WindowBoundsRect | null
  listRegisteredWindowKeys(): readonly string[]
}

/** PTY holder operations supplied by the desktop adapter (P3/O1b). */
export type WindowOwnershipPtyPort = {
  /** Move a PTY to targetWindowKey ('main' or UUID); returns false if a required live target is gone. */
  movePtyToWindow(ptyId: string, targetWindowKey: string, heldInput?: string): boolean
  /** Bind a newly minted/adopted PTY to its current owner window. */
  bindPtyToWindow(ptyId: string, ownerWindowKey: string): void
  /** Clear explicit holder on PTY exit. */
  clearPtyHolder(ptyId: string): void
}

/** Layout stream port for synchronous atomic publication of ownership changes. */
export type WindowOwnershipLayoutPort = {
  publishOwnerChange(workspaces: readonly WorkspaceIdentity[]): void
}

/** Persistence port backed by P4's AppWindowListCoordinator. */
export type WindowOwnershipPersistencePort = {
  setWindowPayload(
    windowKey: string,
    payload: WindowOwnershipPayload,
    options?: { parentWindowKey?: string }
  ): void
  clearWindowPayload(windowKey: string): void
}

/** Catalog and membership facts supplied by OrcaRuntimeService. */
export type WindowOwnershipCatalogPort = {
  getMembershipInput(): ProjectMembershipInput
  getRestoreCatalogSnapshot(): RestoreCatalogSnapshot
  hasProject(hostId: ExecutionHostId, repoId: string): boolean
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
  getMainActiveWorkspace(): WindowWorkspaceRef | null
  getMainActiveRepoId(): string | null
  /** Read flushed unsaved editor drafts for workspaces moving into another live window (Decision 4). */
  readEditorDraftsForWorkspaces?(
    workspaces: readonly WorkspaceIdentity[]
  ): readonly OwnershipTransferredEditorDraft[]
  describeClaimTitle?(
    claim: WindowClaim,
    options?: { readonly floatingTerminalLabel?: string }
  ): string | null
  describeClaimTitles?(
    claims: readonly WindowClaim[],
    options?: { readonly floatingTerminalLabel?: string }
  ): readonly (string | null)[]
  /** Await initial worktree rows when restoring a project window before the first scan completes (F2). */
  waitForInitialRows?: () => Promise<void>
}

export type WindowOwnershipPorts = {
  windows: WindowOwnershipWindowPort
  ptys: WindowOwnershipPtyPort
  layout: WindowOwnershipLayoutPort
  persistence: WindowOwnershipPersistencePort
  catalog: WindowOwnershipCatalogPort
}

export type PersistedRestoreSource = Promise<readonly PersistedOwnershipWindowRecord[]>

export type ProjectRootLookup = ReadonlyMap<WorkspaceIdentity, ProjectRef | null>

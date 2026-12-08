import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { ItemGoneEvent } from '../../../shared/window-ownership/window-claim-mutations'
import type {
  PrunedRestoreClaimsResult,
  RestoredWindowClaimRecord
} from '../../../shared/window-ownership/window-claim-restore'
import {
  MAIN_WINDOW_KEY,
  type WindowClaim,
  type WindowOwnershipSnapshot,
  type WindowOwnershipView,
  type WindowWorkspaceRef,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type {
  ClaimOptions,
  ClaimResult,
  ClaimTarget,
  WindowBoundsRect,
  WindowMoveDestinationsResult,
  WindowOwnershipListResult
} from '../../../shared/window-ownership/window-ownership-contracts'
import { WindowGroupOwnership } from './window-group-service'
import type { PersistedRestoreSource, WindowOwnershipPorts } from './window-ownership-ports'
import { computeWindowMoveDestinations } from './window-move-destinations'
import {
  buildWindowOwnershipList,
  describeAllOwnedWindowTitles,
  describeOwnedClaimsTitle,
  describeOwnedWindowTitle,
  windowViewOf
} from './window-ownership-listing'
import {
  runGuardedWindowClosing,
  runReleaseWindowClaimItems,
  runReleaseWindowClaims,
  runWindowClosedTransfer
} from './window-ownership-close-release'
import {
  listDeadClaimedWindowKeys,
  runDropAllBotClaimsMutation,
  runFinishRestore,
  runItemGoneMutation
} from './window-ownership-lifecycle'
import {
  bindWindowPty,
  syncWindowPtyHolders,
  unbindWindowPty
} from './window-ownership-pty-binding'
import { WindowMembershipReconciler } from './window-ownership-created-worktree'
import { runFocusWindowOrReopenMain } from './window-ownership-reopen'
import { runBeginRestore } from './window-ownership-restore'
import { WindowOwnershipState } from './window-ownership-state'
import type { RuntimeRehydrationBarrier } from './runtime-rehydration-barrier'
import { executeWindowClaim } from './window-ownership-transfer'
import { executeWindowClaimBatch } from './window-ownership-transfer-batch'
import {
  createNoopWindowOwnershipPorts,
  mergeWindowOwnershipPorts
} from './window-ownership-validation'

export const TARGET_READY_TIMEOUT_MS = 10_000
export const QUIESCE_RELEASE_TIMEOUT_MS = 1_000
export const INITIAL_ROWS_WAIT_TIMEOUT_MS = 300

export type WindowOwnershipServiceOptions = {
  readonly targetReadyTimeoutMs?: number
  readonly quiesceTimeoutMs?: number
  readonly initialRowsWaitTimeoutMs?: number
  readonly onQuitAborted?: () => void
}

export class WindowOwnershipService {
  private ports: WindowOwnershipPorts
  private readonly targetReadyTimeoutMs: number
  private readonly quiesceTimeoutMs: number
  private readonly initialRowsWaitTimeoutMs: number
  private readonly onQuitAborted?: () => void
  private readonly state = new WindowOwnershipState()
  private readonly reconciler: WindowMembershipReconciler
  /** Tab windows: pop-out, moves between a workspace's windows, Move back, S6/S7 routing (stage 2). */
  readonly groups: WindowGroupOwnership
  readonly runtimeRehydration: RuntimeRehydrationBarrier

  private readyPromise: Promise<void> = Promise.resolve()
  private mutationQueue: Promise<void> = Promise.resolve()

  constructor(
    ports: Partial<WindowOwnershipPorts> = {},
    options: WindowOwnershipServiceOptions = {}
  ) {
    this.ports = mergeWindowOwnershipPorts(createNoopWindowOwnershipPorts(), ports)
    this.targetReadyTimeoutMs = options.targetReadyTimeoutMs ?? TARGET_READY_TIMEOUT_MS
    this.quiesceTimeoutMs = options.quiesceTimeoutMs ?? QUIESCE_RELEASE_TIMEOUT_MS
    this.initialRowsWaitTimeoutMs = options.initialRowsWaitTimeoutMs ?? INITIAL_ROWS_WAIT_TIMEOUT_MS
    this.onQuitAborted = options.onQuitAborted
    this.runtimeRehydration = this.state.runtimeRehydration
    this.groups = new WindowGroupOwnership(this.state, {
      getPorts: () => this.ports,
      quiesceTimeoutMs: this.quiesceTimeoutMs,
      targetReadyTimeoutMs: this.targetReadyTimeoutMs,
      enqueueMutation: (task) => this.enqueueMutation(task)
    })
    this.reconciler = new WindowMembershipReconciler(this.state, {
      getPorts: () => this.ports,
      getQuiesceTimeoutMs: () => this.quiesceTimeoutMs,
      enqueueMutation: (task) => this.enqueueMutation(task)
    })
  }

  get ready(): Promise<void> {
    return this.readyPromise
  }

  setPorts(ports: Partial<WindowOwnershipPorts>): void {
    this.ports = mergeWindowOwnershipPorts(this.ports, ports)
  }

  setBotHomeTabGuard(guard: WindowOwnershipPorts['catalog']['isBotHomeTab']): void {
    this.ports = { ...this.ports, catalog: { ...this.ports.catalog, isBotHomeTab: guard } }
  }

  setOnHasClaimsChanged(listener: ((hasClaims: boolean) => void) | null): void {
    this.state.setOnHasClaimsChanged(listener)
  }

  hasSecondaryClaims = (): boolean => this.state.hasSecondaryClaims()

  hasNonMainOwners = (): boolean => this.state.hasNonMainOwners()

  /** One Map.get; absent means the main window. */
  ownerOf = (ws: WorkspaceIdentity): string => this.state.applied.get(ws) ?? MAIN_WINDOW_KEY

  /** What `windowKey` draws of a workspace: all, none, or some of its groups. */
  shareOf = (windowKey: string, ws: WorkspaceIdentity) => this.groups.shareOf(windowKey, ws)

  isWindowClosing = (windowKey: string): boolean => this.state.closingWindows.has(windowKey)

  waitForOwnershipSettled(): Promise<void> {
    return this.mutationQueue
  }

  claimsSnapshot(): WindowOwnershipSnapshot {
    return this.state.claimsSnapshot()
  }

  listWindows(): WindowOwnershipListResult {
    return buildWindowOwnershipList(this.state, this.ports)
  }

  listMoveDestinations(item: unknown): WindowMoveDestinationsResult {
    return computeWindowMoveDestinations(this.state, this.ports, item)
  }

  describeClaimTitle = (claim: WindowClaim): string | null =>
    describeOwnedClaimsTitle(this.ports, [claim])

  describeClaimsTitle = (claims: readonly WindowClaim[]): string | null =>
    describeOwnedClaimsTitle(this.ports, claims)

  describeWindowTitle(windowKey: string): string {
    return describeOwnedWindowTitle(this.state, this.ports, windowKey)
  }

  describeAllWindowTitles(): Map<string, string> {
    return describeAllOwnedWindowTitles(this.state, this.ports)
  }

  onStateChanged(listener: () => void): () => void {
    return this.state.onStateChanged(listener)
  }

  focusWindow(windowKey: string): boolean {
    return (
      this.ports.windows.isLive(windowKey) && this.ports.windows.focusWindow(windowKey, 'focus')
    )
  }

  focusWindowOrReopenMain(windowKey: string): Promise<boolean> {
    return runFocusWindowOrReopenMain(this.ports, windowKey)
  }

  activeWorkspaceOf(windowKey: string): WindowWorkspaceRef | null {
    return windowViewOf(this.state, this.ports, windowKey).activeWorkspace
  }

  getWindowView(windowKey: string): WindowOwnershipView {
    return windowViewOf(this.state, this.ports, windowKey)
  }

  updateWindowView(windowKey: string, patch: Partial<WindowOwnershipView>): void {
    this.state.updateWindowView(this.ports, windowKey, patch)
  }

  bindPty(ptyId: string, ws: WorkspaceIdentity, tabId?: string): void {
    if (!this.state.applied.has(ws)) {
      this.reconcileNewProjectWorkspacesIfDirty()
    }
    bindWindowPty(this.state, this.ports, ptyId, ws, tabId)
  }

  unbindPty(ptyId: string): void {
    unbindWindowPty(this.state, this.ports, ptyId)
  }

  hasPtyBinding(ptyId: string): boolean {
    return this.state.workspaceByPty.has(ptyId)
  }

  workspaceOfPty(ptyId: string): WorkspaceIdentity | undefined {
    return this.state.workspaceByPty.get(ptyId)
  }

  /** Rebind every bound PTY belonging to `windowKey` once that window opens (F9). */
  syncWindowPtyHolders(windowKey: string): void {
    syncWindowPtyHolders(this.state, this.ports, windowKey)
  }

  beginRestore(loadRecordsPromise: PersistedRestoreSource): Promise<PrunedRestoreClaimsResult> {
    const run = runBeginRestore(this.state, this.ports, loadRecordsPromise)
    this.readyPromise = run.then(
      () => {},
      () => {}
    )
    return run
  }

  getRestoredWindowRecord(windowKey: string): RestoredWindowClaimRecord | undefined {
    return this.state.restoredRecordsByKey.get(windowKey)
  }

  async finishRestore(registeredWindowKeys?: ReadonlySet<string>): Promise<void> {
    await this.readyPromise
    await this.enqueueMutation(() => runFinishRestore({ ...this.baseCtx(), registeredWindowKeys }))
  }

  claim = (item: WindowClaim, target: ClaimTarget, opts: ClaimOptions): Promise<ClaimResult> =>
    executeWindowClaim({ ...this.claimCtx(), item, target, opts })

  claimBatch = (
    items: readonly WindowClaim[],
    target: ClaimTarget,
    opts: ClaimOptions
  ): Promise<ClaimResult> => executeWindowClaimBatch({ ...this.claimCtx(), items, target, opts })

  async release(windowKey: string, item?: WindowClaim): Promise<void> {
    if (windowKey === MAIN_WINDOW_KEY) {
      return
    }
    await this.enqueueMutation(() =>
      runReleaseWindowClaims({ ...this.claimCtx(), windowKey, item })
    )
  }

  async releaseItems(items: readonly WindowClaim[]): Promise<void> {
    if (items.length === 0) {
      return
    }
    await this.enqueueMutation(() => runReleaseWindowClaimItems({ ...this.claimCtx(), items }))
  }

  async handleWindowClosing(windowKey: string, bounds: WindowBoundsRect | null): Promise<void> {
    await runGuardedWindowClosing({
      ...this.baseCtx(),
      windowKey,
      bounds,
      enqueueMutation: (task) => this.enqueueMutation(task)
    })
  }

  async handleWindowUnregistered(
    windowKey: string,
    bounds: WindowBoundsRect | null = null
  ): Promise<void> {
    if (windowKey === MAIN_WINDOW_KEY || this.state.frozenForQuit) {
      return
    }
    await this.enqueueMutation(() =>
      runWindowClosedTransfer({ ...this.baseCtx(), windowKey, bounds, skipQuiesce: true })
    )
  }

  itemGone(item: ItemGoneEvent): void {
    if (this.state.claimsByWindow.size === 0) {
      return
    }
    void this.enqueueMutation(() => runItemGoneMutation({ ...this.baseCtx(), item }))
  }

  /** Drop every bot claim in one mutation (for example when Bots is turned off). */
  dropAllBotClaims = (): Promise<void> =>
    this.state.hasBotClaims()
      ? this.enqueueMutation(() => runDropAllBotClaimsMutation(this.baseCtx()))
      : Promise.resolve()

  focusSecondaryTabOwner = (ws: WorkspaceIdentity, tabId: string): boolean => {
    const owner = this.groups.ownerOfTab(ws, tabId)
    return owner !== MAIN_WINDOW_KEY && this.focusWindow(owner)
  }

  /** Synchronously flush pending new-project workspace placement only when rows are dirty (F8/R3). Returns true if async reconciliation is still needed. */
  reconcileNewProjectWorkspacesIfDirty(): boolean {
    return this.reconciler.reconcileNewProjectWorkspacesIfDirty()
  }

  /** Place a newly created or re-created worktree into its owning window immediately (N6, Owner Decision 5). */
  reconcileCreatedWorktree(
    hostId: ExecutionHostId,
    workspaceKey: string,
    instanceId?: string
  ): Promise<void> {
    return this.reconciler.reconcileCreatedWorktree(hostId, workspaceKey, instanceId)
  }

  scheduleMembershipReconcile(): void {
    this.reconciler.schedule()
  }

  reconcileMembershipNow(): Promise<void> {
    return this.reconciler.reconcileNow()
  }

  freezeForQuit(): void {
    this.state.frozenForQuit = true
  }

  isFrozenForQuit(): boolean {
    return this.state.frozenForQuit
  }

  resumeAfterQuitAborted(): void {
    if (!this.state.frozenForQuit) {
      return
    }
    this.state.frozenForQuit = false
    for (const windowKey of listDeadClaimedWindowKeys(this.state, this.ports)) {
      void this.handleWindowUnregistered(windowKey)
    }
    this.onQuitAborted?.()
  }

  private baseCtx() {
    const { state, ports, quiesceTimeoutMs, groups } = this
    return { state, ports, quiesceTimeoutMs, groups }
  }
  private claimCtx() {
    const { targetReadyTimeoutMs, initialRowsWaitTimeoutMs } = this
    return { ...this.baseCtx(), targetReadyTimeoutMs, initialRowsWaitTimeoutMs }
  }
  private enqueueMutation(task: () => Promise<void>): Promise<void> {
    const next = this.mutationQueue.then(task, task)
    this.mutationQueue = next.then(
      () => {},
      () => {}
    )
    return next
  }
}

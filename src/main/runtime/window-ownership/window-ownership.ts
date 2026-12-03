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
  ClosedWindowRecord,
  WindowBoundsRect,
  WindowMoveDestinationsResult,
  WindowOwnershipListResult
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { PersistedRestoreSource, WindowOwnershipPorts } from './window-ownership-ports'
import { computeWindowMoveDestinations } from './window-move-destinations'
import {
  buildWindowOwnershipList,
  describeAllOwnedWindowTitles,
  describeOwnedWindowTitle
} from './window-ownership-listing'
import {
  runGuardedWindowClosing,
  runReleaseWindowClaims,
  runWindowClosedTransfer
} from './window-ownership-close-release'
import {
  listDeadClaimedWindowKeys,
  reconcileNewProjectWorkspacesSync,
  runFinishRestore,
  runItemGoneMutation,
  runMembershipReconcile,
  syncWindowPtyHolders
} from './window-ownership-lifecycle'
import { runFocusWindowOrReopenMain, runReopenLastClosedWindow } from './window-ownership-reopen'
import { bindWindowPty, unbindWindowPty } from './window-ownership-pty-bindings'
import { runBeginRestore } from './window-ownership-restore'
import { EMPTY_VIEW, WindowOwnershipState } from './window-ownership-state'
import { executeWindowClaim } from './window-ownership-transfer'
import {
  createNoopWindowOwnershipPorts,
  mergeWindowOwnershipPorts
} from './window-ownership-validation'

export const TARGET_READY_TIMEOUT_MS = 10_000
export const QUIESCE_RELEASE_TIMEOUT_MS = 1_000

export type WindowOwnershipServiceOptions = {
  readonly targetReadyTimeoutMs?: number
  readonly quiesceTimeoutMs?: number
}

export class WindowOwnershipService {
  private ports: WindowOwnershipPorts
  private readonly targetReadyTimeoutMs: number
  private readonly quiesceTimeoutMs: number
  private readonly state = new WindowOwnershipState()

  private membershipReconcileQueued = false
  private membershipDirtyVersion = 0
  private lastReconciledMembershipVersion = 0
  private readyPromise: Promise<void> = Promise.resolve()
  private mutationQueue: Promise<void> = Promise.resolve()

  constructor(
    ports: Partial<WindowOwnershipPorts> = {},
    options: WindowOwnershipServiceOptions = {}
  ) {
    this.ports = mergeWindowOwnershipPorts(createNoopWindowOwnershipPorts(), ports)
    this.targetReadyTimeoutMs = options.targetReadyTimeoutMs ?? TARGET_READY_TIMEOUT_MS
    this.quiesceTimeoutMs = options.quiesceTimeoutMs ?? QUIESCE_RELEASE_TIMEOUT_MS
  }

  get ready(): Promise<void> {
    return this.readyPromise
  }

  setPorts(ports: Partial<WindowOwnershipPorts>): void {
    this.ports = mergeWindowOwnershipPorts(this.ports, ports)
  }

  setOnHasClaimsChanged(listener: ((hasClaims: boolean) => void) | null): void {
    this.state.setOnHasClaimsChanged(listener)
  }

  hasSecondaryClaims(): boolean {
    return this.state.hasSecondaryClaims()
  }

  hasNonMainOwners(): boolean {
    return this.state.hasNonMainOwners()
  }

  /** One Map.get; absent means the main window. */
  ownerOf(ws: WorkspaceIdentity): string {
    return this.state.applied.get(ws) ?? MAIN_WINDOW_KEY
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

  describeClaimTitle(claim: WindowClaim): string | null {
    const floatingTerminalLabel = this.ports.windows.translateLabel?.('floatingTerminal')
    return this.ports.catalog.describeClaimTitle?.(claim, { floatingTerminalLabel }) ?? null
  }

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
    if (windowKey === MAIN_WINDOW_KEY) {
      return this.ports.catalog.getMainActiveWorkspace()
    }
    return this.state.viewsByWindow.get(windowKey)?.activeWorkspace ?? null
  }

  getWindowView(windowKey: string): WindowOwnershipView {
    if (windowKey === MAIN_WINDOW_KEY) {
      return {
        activeWorkspace: this.ports.catalog.getMainActiveWorkspace(),
        activeRepoId: this.ports.catalog.getMainActiveRepoId()
      }
    }
    return this.state.viewsByWindow.get(windowKey) ?? EMPTY_VIEW
  }

  updateWindowView(windowKey: string, patch: Partial<WindowOwnershipView>): void {
    this.state.updateWindowView(this.ports, windowKey, patch)
  }

  hasLastClosedWindow(): boolean {
    return this.state.lastClosedWindow !== null
  }

  takeLastClosedWindow(): ClosedWindowRecord | null {
    return this.state.takeLastClosedWindow()
  }

  reopenLastClosedWindow(options?: {
    readonly expectedWindowKey?: string
  }): Promise<ClaimResult | null> {
    return runReopenLastClosedWindow({
      state: this.state,
      expectedWindowKey: options?.expectedWindowKey,
      claim: (item, target, bounds) =>
        this.claim(item, target, { cause: 'user', select: true, bounds })
    })
  }

  bindPty(ptyId: string, ws: WorkspaceIdentity): void {
    if (!this.state.applied.has(ws)) {
      this.reconcileNewProjectWorkspacesIfDirty()
    }
    bindWindowPty(this.state, this.ports, ptyId, ws)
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

  claim(item: WindowClaim, target: ClaimTarget, opts: ClaimOptions): Promise<ClaimResult> {
    return executeWindowClaim({
      ...this.baseCtx(),
      item,
      target,
      opts,
      targetReadyTimeoutMs: this.targetReadyTimeoutMs
    })
  }

  async release(windowKey: string, item?: WindowClaim): Promise<void> {
    if (windowKey === MAIN_WINDOW_KEY) {
      return
    }
    await this.enqueueMutation(() =>
      runReleaseWindowClaims({
        ...this.baseCtx(),
        windowKey,
        item,
        targetReadyTimeoutMs: this.targetReadyTimeoutMs
      })
    )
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

  /** Synchronously flush pending new-project workspace placement only when rows are dirty (F8/R3). */
  reconcileNewProjectWorkspacesIfDirty(): void {
    if (
      this.membershipDirtyVersion === this.lastReconciledMembershipVersion ||
      this.state.claimsByWindow.size === 0 ||
      !this.state.hasProjectClaims()
    ) {
      return
    }
    const version = this.membershipDirtyVersion
    if (!reconcileNewProjectWorkspacesSync(this.state, this.ports)) {
      this.lastReconciledMembershipVersion = version
    }
  }

  scheduleMembershipReconcile(): void {
    if (this.state.claimsByWindow.size === 0) {
      return
    }
    this.membershipDirtyVersion += 1
    if (this.membershipReconcileQueued) {
      return
    }
    this.membershipReconcileQueued = true
    queueMicrotask(() => {
      this.membershipReconcileQueued = false
      if (this.lastReconciledMembershipVersion !== this.membershipDirtyVersion) {
        void this.reconcileMembershipNow()
      }
    })
  }

  async reconcileMembershipNow(): Promise<void> {
    if (this.state.claimsByWindow.size === 0) {
      return
    }
    await this.enqueueMutation(async () => {
      const version = this.membershipDirtyVersion
      await runMembershipReconcile(this.baseCtx())
      this.lastReconciledMembershipVersion = version
    })
  }

  freezeForQuit(): void {
    this.state.frozenForQuit = true
  }

  resumeAfterQuitAborted(): void {
    if (!this.state.frozenForQuit) {
      return
    }
    this.state.frozenForQuit = false
    for (const windowKey of listDeadClaimedWindowKeys(this.state, this.ports)) {
      void this.handleWindowUnregistered(windowKey)
    }
  }

  private baseCtx() {
    return { state: this.state, ports: this.ports, quiesceTimeoutMs: this.quiesceTimeoutMs }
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

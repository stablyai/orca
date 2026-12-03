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
  WindowOwnershipListResult
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { PersistedRestoreSource, WindowOwnershipPorts } from './window-ownership-ports'
import {
  listDeadClaimedWindowKeys,
  reconcileNewProjectWorkspacesSync,
  runFinishRestore,
  runItemGoneMutation,
  runMembershipReconcile,
  runReleaseWindowClaims,
  runWindowClosedTransfer,
  syncWindowPtyHolders
} from './window-ownership-lifecycle'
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
    return this.state.listWindows(this.ports)
  }

  focusWindow(windowKey: string): boolean {
    return (
      this.ports.windows.isLive(windowKey) && this.ports.windows.focusWindow(windowKey, 'focus')
    )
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

  takeLastClosedWindow(): ClosedWindowRecord | null {
    const record = this.state.lastClosedWindow
    this.state.lastClosedWindow = null
    return record
  }

  bindPty(ptyId: string, ws: WorkspaceIdentity): void {
    if (!this.state.applied.has(ws)) {
      this.reconcileNewProjectWorkspacesIfDirty()
    }
    this.state.bindPty(this.ports, ptyId, ws)
  }

  unbindPty(ptyId: string): void {
    this.state.unbindPty(this.ports, ptyId)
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
    await this.enqueueMutation(() =>
      runFinishRestore({
        state: this.state,
        ports: this.ports,
        quiesceTimeoutMs: this.quiesceTimeoutMs,
        registeredWindowKeys
      })
    )
  }

  claim(item: WindowClaim, target: ClaimTarget, opts: ClaimOptions): Promise<ClaimResult> {
    return executeWindowClaim({
      state: this.state,
      ports: this.ports,
      item,
      target,
      opts,
      targetReadyTimeoutMs: this.targetReadyTimeoutMs,
      quiesceTimeoutMs: this.quiesceTimeoutMs
    })
  }

  async release(windowKey: string, item?: WindowClaim): Promise<void> {
    if (windowKey === MAIN_WINDOW_KEY) {
      return
    }
    await this.enqueueMutation(() =>
      runReleaseWindowClaims({
        state: this.state,
        ports: this.ports,
        windowKey,
        item,
        quiesceTimeoutMs: this.quiesceTimeoutMs
      })
    )
  }

  async handleWindowClosing(windowKey: string, bounds: WindowBoundsRect | null): Promise<void> {
    if (
      windowKey === MAIN_WINDOW_KEY ||
      this.state.frozenForQuit ||
      this.state.closingWindows.has(windowKey)
    ) {
      return
    }
    this.state.closingWindows.add(windowKey)
    try {
      await this.enqueueMutation(() =>
        runWindowClosedTransfer({
          state: this.state,
          ports: this.ports,
          windowKey,
          bounds,
          quiesceTimeoutMs: this.quiesceTimeoutMs,
          skipQuiesce: false
        })
      )
    } finally {
      this.state.closingWindows.delete(windowKey)
    }
  }

  async handleWindowUnregistered(
    windowKey: string,
    bounds: WindowBoundsRect | null = null
  ): Promise<void> {
    if (windowKey === MAIN_WINDOW_KEY || this.state.frozenForQuit) {
      return
    }
    await this.enqueueMutation(() =>
      runWindowClosedTransfer({
        state: this.state,
        ports: this.ports,
        windowKey,
        bounds,
        quiesceTimeoutMs: this.quiesceTimeoutMs,
        skipQuiesce: true
      })
    )
  }

  itemGone(item: ItemGoneEvent): void {
    if (this.state.claimsByWindow.size === 0) {
      return
    }
    void this.enqueueMutation(() =>
      runItemGoneMutation({
        state: this.state,
        ports: this.ports,
        item,
        quiesceTimeoutMs: this.quiesceTimeoutMs
      })
    )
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
    // Coalesce O(rows) lineage/membership planning to once per task (R3).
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
      await runMembershipReconcile({
        state: this.state,
        ports: this.ports,
        quiesceTimeoutMs: this.quiesceTimeoutMs
      })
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

  private enqueueMutation(task: () => Promise<void>): Promise<void> {
    const next = this.mutationQueue.then(task, task)
    this.mutationQueue = next.then(
      () => {},
      () => {}
    )
    return next
  }
}

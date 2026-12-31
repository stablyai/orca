import type { ItemGoneEvent } from '../../../shared/window-ownership/window-claim-mutations'
import type { WindowItemRemap } from '../../../shared/window-ownership/window-claim-workspace-migration'
import type {
  PrunedRestoreClaimsResult,
  RestoredWindowClaimRecord
} from '../../../shared/window-ownership/window-claim-restore'
import {
  MAIN_WINDOW_KEY,
  type WindowClaim,
  type WindowOwnershipSnapshot,
  type WindowOwnershipView,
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
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { LayoutTab } from '#shared/workspace-layout/workspace-layout-model'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { WindowGroupOwnership } from './window-group-service'
import {
  INITIAL_ROWS_WAIT_TIMEOUT_MS,
  QUIESCE_RELEASE_TIMEOUT_MS,
  TARGET_READY_TIMEOUT_MS,
  type PersistedRestoreSource,
  type WindowOwnershipPorts,
  type WindowOwnershipServiceOptions
} from './window-ownership-ports'
import { computeWindowMoveDestinations } from './window-move-destinations'
import {
  buildWindowOwnershipList,
  describeAllOwnedWindowTitles,
  describeOwnedClaimsTitle,
  describeOwnedWindowTitle,
  windowViewOf
} from './window-ownership-listing'
import { runGuardedWindowClosing, runWindowClosedTransfer } from './window-ownership-close-release'
import {
  runReleaseWindowClaimItems,
  runReleaseWindowClaims,
  type ReleaseOptions
} from './window-ownership-release'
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
import {
  runFocusWindowOrReopenMain,
  runReleaseDeadSecondaryWindow
} from './window-ownership-reopen'
import { runBeginRestore } from './window-ownership-restore'
import { WindowOwnershipState } from './window-ownership-state'
import { WorkspaceTransferLocks } from './workspace-transfer-locks'
import type { RuntimeRehydrationBarrier } from './runtime-rehydration-barrier'
import { executeWindowClaim } from './window-ownership-transfer'
import { executeWindowClaimBatch } from './window-ownership-transfer-batch'
import {
  runMigrateLocalWorktreeIds,
  runRemapWindowItems
} from './window-ownership-workspace-migration'
import {
  createNoopWindowOwnershipPorts,
  mergeWindowOwnershipPorts
} from './window-ownership-validation'

export {
  INITIAL_ROWS_WAIT_TIMEOUT_MS,
  QUIESCE_RELEASE_TIMEOUT_MS,
  TARGET_READY_TIMEOUT_MS,
  type WindowOwnershipServiceOptions
}

export class WindowOwnershipService {
  private ports: WindowOwnershipPorts
  private readonly targetReadyTimeoutMs: number
  private readonly quiesceTimeoutMs: number
  private readonly initialRowsWaitTimeoutMs: number
  private readonly onQuitAborted?: () => void
  private readonly state = new WindowOwnershipState(
    new WorkspaceTransferLocks((locked) => this.ports.windows.sendTransfersChanged?.(locked))
  )
  private readonly reconciler: WindowMembershipReconciler
  /** Tab windows: pop-out, moves between a workspace's windows, Move back, routing across owners. */
  readonly groups: WindowGroupOwnership
  readonly runtimeRehydration: RuntimeRehydrationBarrier

  private pendingRestore?: { claims: PromiseWithResolvers<void>; ready: PromiseWithResolvers<void> }
  private claimsReadyPromise: Promise<void> = Promise.resolve()
  private readyPromise: Promise<void> = Promise.resolve()
  private mutationQueue: Promise<void> = Promise.resolve()
  private restoreSettlingRequested = false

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

  // The desktop backend admits paired clients before it installs the window host.
  expectInitialRestore(): void {
    this.pendingRestore ??= { claims: Promise.withResolvers(), ready: Promise.withResolvers() }
    this.claimsReadyPromise = this.pendingRestore.claims.promise
    this.readyPromise = this.pendingRestore.ready.promise
  }

  get claimsReady(): Promise<void> {
    return this.claimsReadyPromise
  }
  get ready(): Promise<void> {
    return this.readyPromise
  }
  setPorts = (ports: Partial<WindowOwnershipPorts>): void => {
    this.ports = mergeWindowOwnershipPorts(this.ports, ports)
  }
  setBotHomeTabGuard = (guard: WindowOwnershipPorts['catalog']['isBotHomeTab']): void => {
    this.ports = { ...this.ports, catalog: { ...this.ports.catalog, isBotHomeTab: guard } }
  }
  isBotHomeTab = (ws: WorkspaceIdentity, tab: LayoutTab): boolean => {
    const hostId = getExecutionHostIdFromWorktreeHostIdentity(ws) ?? LOCAL_EXECUTION_HOST_ID
    const key = getWorktreeIdFromHostIdentity(ws)
    return this.ports.catalog.isBotHomeTab?.(hostId, key, tab) === true
  }
  isArchivedWorkspace = (ws: WorkspaceIdentity): boolean => {
    const hostId = getExecutionHostIdFromWorktreeHostIdentity(ws) ?? LOCAL_EXECUTION_HOST_ID
    const row = this.ports.catalog.findWorkspaceRow(hostId, getWorktreeIdFromHostIdentity(ws))
    return row.exists && row.isArchived
  }
  setOnHasClaimsChanged = (listener: ((hasClaims: boolean) => void) | null): void => {
    this.state.setOnHasClaimsChanged(listener)
  }
  hasSecondaryClaims = (): boolean => this.state.hasSecondaryClaims()
  hasNonMainOwners = (): boolean => this.state.hasNonMainOwners()
  ownerOf = (ws: WorkspaceIdentity): string => this.groups.ownerOfTab(ws, null)
  shareOf = (windowKey: string, ws: WorkspaceIdentity) => this.groups.shareOf(windowKey, ws)
  isWindowClosing = (windowKey: string): boolean => this.state.closingWindows.has(windowKey)
  waitForOwnershipSettled = (): Promise<void> => this.mutationQueue
  claimsSnapshot = (): WindowOwnershipSnapshot => this.state.claimsSnapshot()
  listWindows = (): WindowOwnershipListResult => buildWindowOwnershipList(this.state, this.ports)
  listMoveDestinations = (item: unknown): WindowMoveDestinationsResult =>
    computeWindowMoveDestinations(this.state, this.ports, item)
  describeClaimTitle = (claim: WindowClaim): string | null => this.describeClaimsTitle([claim])
  describeClaimsTitle = (claims: readonly WindowClaim[]): string | null =>
    describeOwnedClaimsTitle(this.ports, claims)
  describeWindowTitle = (windowKey: string): string =>
    describeOwnedWindowTitle(this.state, this.ports, windowKey)
  describeAllWindowTitles = (): Map<string, string> =>
    describeAllOwnedWindowTitles(this.state, this.ports)
  onStateChanged = (listener: () => void): (() => void) => this.state.onStateChanged(listener)
  focusWindow = (windowKey: string): boolean =>
    this.ports.windows.isLive(windowKey) && this.ports.windows.focusWindow(windowKey, 'focus')
  focusWindowOrReopenMain = (windowKey: string): Promise<boolean> =>
    runFocusWindowOrReopenMain(this.ports, windowKey, (deadKey, expectedRendererId) =>
      this.handleWindowRendererGone(deadKey, expectedRendererId)
    )
  activeWorkspaceOf = (windowKey: string) => this.getWindowView(windowKey).activeWorkspace
  getWindowView = (windowKey: string): WindowOwnershipView =>
    windowViewOf(this.state, this.ports, windowKey)
  updateWindowView = (windowKey: string, patch: Partial<WindowOwnershipView>): void => {
    this.state.updateWindowView(this.ports, windowKey, patch)
  }
  bindPty(ptyId: string, ws: WorkspaceIdentity, tabId?: string): void {
    if (!this.state.applied.has(ws)) {
      this.reconcileNewProjectWorkspacesIfDirty()
    }
    bindWindowPty(this.state, this.ports, ptyId, ws, tabId)
  }
  unbindPty = (ptyId: string): void => unbindWindowPty(this.state, this.ports, ptyId)
  hasPtyBinding = (ptyId: string): boolean => this.state.workspaceByPty.has(ptyId)
  workspaceOfPty = (ptyId: string): WorkspaceIdentity | undefined =>
    this.state.workspaceByPty.get(ptyId)
  syncWindowPtyHolders = (windowKey: string): void =>
    syncWindowPtyHolders(this.state, this.ports, windowKey)

  beginRestore(
    loadRecordsPromise: PersistedRestoreSource,
    owners?: Readonly<Record<string, string>>
  ): Promise<PrunedRestoreClaimsResult> {
    const claims = this.pendingRestore?.claims ?? Promise.withResolvers<void>()
    this.claimsReadyPromise = claims.promise
    const resolveClaimsReady = (): void => claims.resolve()
    this.restoreSettlingRequested = false
    this.state.onRestoreRowsApplied = undefined
    const run = runBeginRestore(
      this.state,
      this.ports,
      loadRecordsPromise,
      resolveClaimsReady,
      (task) => this.enqueueMutation(task),
      (arrived) => {
        this.state.onRestoreRowsApplied = arrived ? undefined : this.resumeOwnerSettlement
      },
      owners
    )
    this.readyPromise = run.then(resolveClaimsReady, resolveClaimsReady)
    this.pendingRestore?.ready.resolve(this.readyPromise)
    this.pendingRestore = undefined
    return run
  }

  getRestoredWindowRecord = (windowKey: string): RestoredWindowClaimRecord | undefined =>
    this.state.restoredRecordsByKey.get(windowKey)

  finishRestore = async (registeredWindowKeys?: ReadonlySet<string>): Promise<boolean> => {
    await this.readyPromise
    return this.enqueueMutation(() =>
      runFinishRestore({
        state: this.state,
        ports: this.ports,
        quiesceTimeoutMs: this.quiesceTimeoutMs,
        groups: this.groups,
        registeredWindowKeys
      })
    )
  }

  private resumeOwnerSettlement = (): void => {
    if (this.restoreSettlingRequested) {
      this.settleOwners()
    }
  }

  settleOwners = (): void => {
    this.restoreSettlingRequested = true
    if (this.state.frozenForQuit) {
      return
    }
    if (this.state.hasMembershipClaims() && this.state.onRestoreRowsApplied) {
      console.info('[window-ownership] initial rows pending after restore; skipping adoption')
      return
    }
    this.ports.ptys.onOwnersSettled?.()
  }

  claim = (item: WindowClaim, target: ClaimTarget, opts: ClaimOptions): Promise<ClaimResult> =>
    executeWindowClaim({
      state: this.state,
      ports: this.ports,
      quiesceTimeoutMs: this.quiesceTimeoutMs,
      groups: this.groups,
      targetReadyTimeoutMs: this.targetReadyTimeoutMs,
      initialRowsWaitTimeoutMs: this.initialRowsWaitTimeoutMs,
      item,
      target,
      opts
    })

  claimBatch = (
    items: readonly WindowClaim[],
    target: ClaimTarget,
    opts: ClaimOptions
  ): Promise<ClaimResult> =>
    executeWindowClaimBatch({
      state: this.state,
      ports: this.ports,
      quiesceTimeoutMs: this.quiesceTimeoutMs,
      targetReadyTimeoutMs: this.targetReadyTimeoutMs,
      initialRowsWaitTimeoutMs: this.initialRowsWaitTimeoutMs,
      items,
      target,
      opts
    })

  release = (
    windowKey: string,
    item?: WindowClaim,
    options?: ReleaseOptions
  ): Promise<ClaimResult> =>
    this.enqueueMutation(() =>
      runReleaseWindowClaims({
        state: this.state,
        ports: this.ports,
        quiesceTimeoutMs: this.quiesceTimeoutMs,
        groups: this.groups,
        targetReadyTimeoutMs: this.targetReadyTimeoutMs,
        windowKey,
        item,
        options
      })
    )

  releaseItems = (items: readonly WindowClaim[], options?: ReleaseOptions): Promise<ClaimResult> =>
    this.enqueueMutation(() =>
      runReleaseWindowClaimItems({
        state: this.state,
        ports: this.ports,
        quiesceTimeoutMs: this.quiesceTimeoutMs,
        targetReadyTimeoutMs: this.targetReadyTimeoutMs,
        items,
        options
      })
    )

  handleWindowClosing = (windowKey: string, bounds: WindowBoundsRect | null): Promise<boolean> =>
    runGuardedWindowClosing({
      state: this.state,
      ports: this.ports,
      quiesceTimeoutMs: this.quiesceTimeoutMs,
      groups: this.groups,
      windowKey,
      bounds,
      enqueueMutation: (task) => this.enqueueMutation(task)
    })

  handleWindowUnregistered = (
    windowKey: string,
    bounds: WindowBoundsRect | null = null
  ): Promise<void> =>
    windowKey === MAIN_WINDOW_KEY || this.state.frozenForQuit
      ? Promise.resolve()
      : this.enqueueMutation(() =>
          runWindowClosedTransfer({
            state: this.state,
            ports: this.ports,
            quiesceTimeoutMs: this.quiesceTimeoutMs,
            groups: this.groups,
            windowKey,
            bounds,
            skipQuiesce: true
          }).then(() => {})
        )

  handleWindowRendererGone = (
    windowKey: string,
    expectedRendererId?: number | null
  ): Promise<void> =>
    windowKey === MAIN_WINDOW_KEY || this.state.frozenForQuit
      ? Promise.resolve()
      : this.enqueueMutation(() =>
          runReleaseDeadSecondaryWindow({
            state: this.state,
            ports: this.ports,
            quiesceTimeoutMs: this.quiesceTimeoutMs,
            groups: this.groups,
            targetReadyTimeoutMs: this.targetReadyTimeoutMs,
            windowKey,
            expectedRendererId:
              expectedRendererId ?? this.ports.windows.getRendererId?.(windowKey) ?? null
          })
        )

  itemGone = (item: ItemGoneEvent): void => {
    if (this.state.claimsByWindow.size > 0) {
      void this.enqueueMutation(() =>
        runItemGoneMutation({
          state: this.state,
          ports: this.ports,
          quiesceTimeoutMs: this.quiesceTimeoutMs,
          item
        })
      )
    }
  }

  migrateLocalWorktreeIds = (ids: readonly (readonly [string, string])[] | undefined): boolean =>
    runMigrateLocalWorktreeIds(this.state, this.ports, ids)
  remapItems = (remap: WindowItemRemap): boolean =>
    runRemapWindowItems(this.state, this.ports, remap)

  dropAllBotClaims = (): Promise<void> =>
    this.state.hasBotClaims()
      ? this.enqueueMutation(() => runDropAllBotClaimsMutation(this.baseCtx()))
      : Promise.resolve()

  focusSecondaryTabOwner = (ws: WorkspaceIdentity, tabId: string): boolean => {
    const owner = this.groups.ownerOfTab(ws, tabId)
    return owner !== MAIN_WINDOW_KEY && this.focusWindow(owner)
  }

  reconcileNewProjectWorkspacesIfDirty = (): boolean =>
    this.reconciler.reconcileNewProjectWorkspacesIfDirty()
  reconcileCreatedWorktree: WindowMembershipReconciler['reconcileCreatedWorktree'] = (...args) =>
    this.reconciler.reconcileCreatedWorktree(...args)
  scheduleMembershipReconcile = (): void => this.reconciler.schedule()
  reconcileMembershipNow = (): Promise<void> => this.reconciler.reconcileNow()
  freezeForQuit = (): void => {
    this.state.frozenForQuit = true
  }
  isFrozenForQuit = (): boolean => this.state.frozenForQuit
  resumeAfterQuitAborted(): void {
    if (!this.state.frozenForQuit) {
      return
    }
    this.state.frozenForQuit = false
    for (const windowKey of listDeadClaimedWindowKeys(this.state, this.ports)) {
      void this.handleWindowUnregistered(windowKey)
    }
    this.resumeOwnerSettlement()
    this.onQuitAborted?.()
  }
  private baseCtx = () => ({
    state: this.state,
    ports: this.ports,
    quiesceTimeoutMs: this.quiesceTimeoutMs,
    groups: this.groups
  })
  private enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
    const next = this.mutationQueue.then(task, task)
    this.mutationQueue = next.then(noop, noop)
    return next
  }
}

const noop = (): void => {}

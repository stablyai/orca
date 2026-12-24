// Tracks attached desktop full-window graph publishers, per-window reload fences,
// per-window reply sequences, grid sizes, and workspace view reports.

import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeGraphStatus,
  type RuntimeSyncWindowGraph,
  type RuntimeSyncWindowGraphResult
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeRendererReloadFence } from './renderer-reload-fence'
import { WindowGridSizes } from '../view-facts/window-grid-sizes'
import { WorkspaceViewReports } from '../view-facts/workspace-view-reports'
import {
  evictAcceptedSnapshotsForClosedWindow,
  type AcceptedRendererMobileSnapshot
} from '../session-tabs/restoration/mobile-session-sync-tracker'

export type AttachedWindowPublisher = {
  readonly windowId: number
  rendererGeneration: string | null
  graphSeq: number
  status: RuntimeGraphStatus
  reloadRevision: number | null
}

export class AttachedWindowPublishers {
  readonly entries = new Map<number, AttachedWindowPublisher>()
  readonly grids = new WindowGridSizes()
  readonly views = new WorkspaceViewReports()
  private readonly pendingMobileResyncByWindow = new Map<number, Set<string>>()
  private secondaryReloadRevision = 0

  // 归属报告必须来自仍存活的同一代渲染器。
  threadWindowGeneration(
    worktreeId: string,
    authoritativeWindowId: number | null,
    rendererGeneration: string | null,
    ready: boolean
  ) {
    const id = this.views.windowIdFor(worktreeId)
    if (id === null) {
      return null
    }
    const generation = this.requestingWindowGeneration(
      id,
      authoritativeWindowId,
      rendererGeneration,
      ready
    )
    return generation === JSON.stringify([id, this.views.generationOf(id)]) ? generation : null
  }

  // 首次打开 Home 时工作区还没有视图，请求窗口本身已完成握手。
  requestingWindowGeneration(
    id: number,
    authoritativeWindowId: number | null,
    rendererGeneration: string | null,
    ready: boolean
  ) {
    const publisher = this.get(id)
    const current =
      id === authoritativeWindowId ? rendererGeneration : publisher?.rendererGeneration
    return current && (id === authoritativeWindowId ? ready : publisher?.status === 'ready')
      ? JSON.stringify([id, current])
      : null
  }

  ensure(windowId: number): AttachedWindowPublisher {
    let publisher = this.entries.get(windowId)
    if (!publisher) {
      publisher = {
        windowId,
        rendererGeneration: null,
        graphSeq: 0,
        status: 'unavailable',
        reloadRevision: null
      }
      this.entries.set(windowId, publisher)
    }
    return publisher
  }

  get(windowId: number): AttachedWindowPublisher | undefined {
    return windowId === HEADLESS_RUNTIME_WINDOW_ID ? undefined : this.entries.get(windowId)
  }

  hasOtherReadyDesktop(excludedWindowId: number): boolean {
    for (const publisher of this.entries.values()) {
      if (
        publisher.windowId !== excludedWindowId &&
        publisher.windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
        publisher.status === 'ready'
      ) {
        return true
      }
    }
    return false
  }

  pickRemainingDesktop(excludedWindowId?: number): AttachedWindowPublisher | null {
    let fallback: AttachedWindowPublisher | null = null
    for (const publisher of this.entries.values()) {
      if (
        publisher.windowId === excludedWindowId ||
        publisher.windowId === HEADLESS_RUNTIME_WINDOW_ID
      ) {
        continue
      }
      if (publisher.status === 'ready') {
        return publisher
      }
      fallback ??= publisher
    }
    return fallback
  }

  beginSecondaryReload(publisher: AttachedWindowPublisher): RuntimeRendererReloadFence | null {
    const wasReloading = publisher.status === 'reloading'
    if (!wasReloading && publisher.status !== 'ready') {
      return null
    }
    publisher.status = 'reloading'
    const revision = ++this.secondaryReloadRevision
    publisher.reloadRevision = revision
    return { revision, recovery: wasReloading ? 'reloading' : 'renderer' }
  }

  cancelSecondaryReload(
    publisher: AttachedWindowPublisher,
    fence: RuntimeRendererReloadFence
  ): boolean {
    if (publisher.reloadRevision !== fence.revision) {
      return false
    }
    publisher.reloadRevision = null
    if (fence.recovery === 'renderer') {
      publisher.status = 'ready'
      return true
    }
    return false
  }

  markReady(windowId: number): AttachedWindowPublisher | undefined {
    const publisher = this.get(windowId)
    if (publisher) {
      publisher.status = 'ready'
      publisher.reloadRevision = null
    }
    return publisher
  }

  markReloading(windowId: number, revision: number): void {
    const publisher = this.get(windowId)
    if (publisher) {
      publisher.status = 'reloading'
      publisher.reloadRevision = revision
    }
  }

  markFailed(windowId: number): void {
    const publisher = this.get(windowId)
    if (publisher) {
      publisher.status = 'unavailable'
      publisher.reloadRevision = null
    }
  }

  recordGrids(windowId: number, graph: RuntimeSyncWindowGraph): boolean {
    if (!graph.terminalGroupGridSizes && !graph.singleGroupWorkspaceGridSize) {
      return false
    }
    this.grids.recordWindow(
      windowId,
      graph.terminalGroupGridSizes,
      graph.singleGroupWorkspaceGridSize
    )
    return true
  }

  dropWindowFacts(windowId: number): string[] {
    this.grids.dropWindow(windowId)
    this.pendingMobileResyncByWindow.delete(windowId)
    return this.views.dropWindow(windowId)
  }

  evictClosedWindow(
    windowId: number,
    remainingWindowId: number,
    isPromotion: boolean,
    acceptedByWorktree: Map<string, AcceptedRendererMobileSnapshot>
  ): string[] {
    const affectedViews = this.dropWindowFacts(windowId)
    evictAcceptedSnapshotsForClosedWindow(acceptedByWorktree, windowId, isPromotion, (worktreeId) =>
      this.requestMobileResync(remainingWindowId, worktreeId)
    )
    return affectedViews
  }

  requestMobileResync(windowId: number, worktreeId: string): void {
    let pending = this.pendingMobileResyncByWindow.get(windowId)
    if (!pending) {
      pending = new Set()
      this.pendingMobileResyncByWindow.set(windowId, pending)
    }
    pending.add(worktreeId)
  }

  consumePendingMobileResync(
    windowId: number,
    incomingWorktrees: ReadonlySet<string> | null,
    isStillStored: (worktreeId: string) => boolean,
    into: Set<string>
  ): void {
    const pending = this.pendingMobileResyncByWindow.get(windowId)
    if (!pending) {
      return
    }
    this.pendingMobileResyncByWindow.delete(windowId)
    for (const worktreeId of pending) {
      if (!incomingWorktrees?.has(worktreeId) && isStillStored(worktreeId)) {
        into.add(worktreeId)
      }
    }
  }

  isCurrentPublisher(windowId: number, rendererGeneration: string): boolean {
    const publisher = this.get(windowId)
    return (
      !!publisher &&
      publisher.status === 'ready' &&
      publisher.rendererGeneration === rendererGeneration
    )
  }

  /** Refreshes main-owned rows and republishes surfaces after a window departs. */
  refreshSurfacesAfterDrop(
    surfaces: {
      refreshOwnedRows: (only?: Iterable<string>) => void
      republish: (opts?: { force?: boolean }) => void
    } | null,
    affectedViews?: readonly string[]
  ): void {
    if (!surfaces) {
      return
    }
    if (affectedViews === undefined || affectedViews.length > 0) {
      surfaces.refreshOwnedRows(affectedViews)
    }
    surfaces.republish({ force: true })
  }

  /** Builds the deferred graph-sync reply closure guarded by this window's reply fence. */
  buildGraphReply(args: {
    windowId: number
    republishedByMain?: boolean
    headlessSeq: { value: number }
    isCurrentState: () => {
      authoritativeWindowId: number | null
      graphStatus: RuntimeGraphStatus
    }
    buildPayload: () => RuntimeSyncWindowGraphResult
    withPreparedSenders?: (
      fn: () => RuntimeSyncWindowGraphResult
    ) => Promise<RuntimeSyncWindowGraphResult>
  }): () => RuntimeSyncWindowGraphResult | Promise<RuntimeSyncWindowGraphResult> {
    const isReplyCurrent = this.beginReplyFence(
      args.windowId,
      args.republishedByMain,
      args.headlessSeq
    )
    const consume = () => {
      const { authoritativeWindowId, graphStatus } = args.isCurrentState()
      if (!isReplyCurrent(authoritativeWindowId, graphStatus)) {
        throw new Error('Runtime graph publisher belongs to a superseded renderer generation')
      }
      return args.buildPayload()
    }
    return () => (args.withPreparedSenders ? args.withPreparedSenders(consume) : consume())
  }

  /** Records a window's reply sequence and returns a predicate checking whether that reply is still current. */
  beginReplyFence(
    windowId: number,
    republishedByMain: boolean | undefined,
    headlessSeq: { value: number }
  ): (authoritativeWindowId: number | null, globalStatus: RuntimeGraphStatus) => boolean {
    const publisher = this.get(windowId)
    if (publisher) {
      const expectedSeq = republishedByMain ? publisher.graphSeq : ++publisher.graphSeq
      return (_authoritativeWindowId, globalStatus) =>
        this.isReplyCurrent(publisher, expectedSeq, globalStatus)
    }
    const expectedSeq = republishedByMain ? headlessSeq.value : ++headlessSeq.value
    return (authoritativeWindowId, globalStatus) =>
      headlessSeq.value === expectedSeq &&
      authoritativeWindowId === windowId &&
      globalStatus === 'ready'
  }

  nextGraphSeq(publisher: AttachedWindowPublisher, republishedByMain?: boolean): number {
    return republishedByMain ? publisher.graphSeq : ++publisher.graphSeq
  }

  recordGeneration(
    publisher: AttachedWindowPublisher | undefined,
    rendererGeneration: string | null | undefined
  ): void {
    if (publisher && rendererGeneration !== undefined) {
      publisher.rendererGeneration = rendererGeneration
    }
  }

  isReplyCurrent(
    publisher: AttachedWindowPublisher,
    expectedGraphSeq: number,
    globalStatus: RuntimeGraphStatus
  ): boolean {
    return (
      this.entries.get(publisher.windowId) === publisher &&
      publisher.graphSeq === expectedGraphSeq &&
      publisher.status === 'ready' &&
      globalStatus === 'ready'
    )
  }

  clearForHeadless(): void {
    this.entries.clear()
    this.pendingMobileResyncByWindow.clear()
    this.views.clearWindows()
  }
}

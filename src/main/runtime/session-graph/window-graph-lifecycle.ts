import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AttachedWindowPublisher } from './attached-window-publishers'
import { HeadlessGraphFallback } from './headless-graph-fallback'
import type { RuntimeRendererReloadFence } from './renderer-reload-fence'
import {
  RUNTIME_GRAPH_RELOAD_TIMEOUT_MS,
  RuntimeGraphReloadLifecycle
} from './runtime-graph-reload-lifecycle'
import type { WindowGraphLifecycleHost } from './window-graph-lifecycle-host'

/** Moves the terminal graph between windows and the host as windows attach, reload, fail and close. */
export class WindowGraphLifecycle {
  readonly headlessFallback: HeadlessGraphFallback

  private readonly reloads = new RuntimeGraphReloadLifecycle({
    timeoutMs: RUNTIME_GRAPH_RELOAD_TIMEOUT_MS,
    onSettled: ({ revision, windowId, outcome, durationMs }) => {
      console.info(
        `[runtime-graph] reload revision=${revision} window=${windowId} outcome=${outcome} durationMs=${durationMs}`
      )
    },
    onTimeout: (_revision, windowId) => this.handleReloadTimeout(windowId)
  })

  constructor(private readonly host: WindowGraphLifecycleHost) {
    this.headlessFallback = new HeadlessGraphFallback(host)
  }

  attachWindow(windowId: number): void {
    const { authority } = this.host
    if (windowId === HEADLESS_RUNTIME_WINDOW_ID) {
      if (authority.windowId === null) {
        authority.windowId = HEADLESS_RUNTIME_WINDOW_ID
      }
      return
    }
    if (authority.isHeadless) {
      if (
        authority.pendingHeadlessPromotionWindowId !== null &&
        windowId !== authority.pendingHeadlessPromotionWindowId
      ) {
        return
      }
      // Promotion reloads the same owner; transition stale handles before its real window publishes.
      this.host.saveWindowlessTerminals()
      authority.pendingHeadlessPromotionWindowId = windowId
      authority.windowId = windowId
      authority.publishers.ensure(windowId)
      this.beginReload(windowId)
      return
    }
    if (authority.windowId === null) {
      // Every windowless gap needs handoff: promoted serve windows can close while new PTYs arrive.
      this.host.saveWindowlessTerminals()
      authority.windowId = windowId
    }
    authority.publishers.ensure(windowId)
  }

  private dropSecondaryOrPromote(windowId: number, remaining: AttachedWindowPublisher): void {
    const { authority, terminals, tabLists } = this.host
    const isPromotion = windowId === authority.windowId
    this.host.focus.notify()
    const affectedViews = authority.publishers.evictClosedWindow(
      windowId,
      remaining.windowId,
      isPromotion,
      tabLists.acceptedRendererSnapshots
    )
    for (const worktreeId of this.host.statusReplicas().dropWindow(windowId)) {
      tabLists.republish(worktreeId)
    }
    const surfaces = this.host.startedSurfaces()
    surfaces?.dropWindow(windowId)
    if (!isPromotion) {
      authority.publishers.refreshSurfacesAfterDrop(surfaces, affectedViews)
      return
    }
    authority.windowId = remaining.windowId
    authority.rendererGeneration = remaining.rendererGeneration
    authority.status = remaining.status
    if (remaining.status === 'ready') {
      this.reloads.settleActive('cancelled')
      terminals.setSideEffectConsumerAvailable(true)
      terminals.refreshWritable()
    }
    authority.publishers.refreshSurfacesAfterDrop(surfaces)
  }

  markRendererReloading(windowId: number): RuntimeRendererReloadFence | null {
    const { authority } = this.host
    if (
      windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      authority.isHeadless &&
      authority.headlessFallbackAvailable
    ) {
      this.attachWindow(windowId)
      const revision = this.reloads.getActiveRevision()
      return authority.windowId === windowId && revision !== null
        ? { revision, recovery: 'headless' }
        : null
    }
    const publisher = authority.publishers.get(windowId)
    if (!publisher && windowId !== authority.windowId) {
      return null
    }
    if (publisher && authority.publishers.hasOtherReadyDesktop(windowId)) {
      return this.host.focus.afterChange(authority.publishers.beginSecondaryReload(publisher))
    }
    if (windowId !== authority.windowId) {
      return null
    }
    if (authority.status === 'reloading') {
      const revision = this.reloads.begin(windowId)
      authority.publishers.markReloading(windowId, revision)
      return {
        revision,
        recovery: authority.shouldRestoreHeadless(windowId) ? 'headless' : 'reloading'
      }
    }
    if (authority.status !== 'ready') {
      return null
    }
    return { revision: this.beginReload(windowId), recovery: 'renderer' }
  }

  private beginReload(windowId: number): number {
    const { authority, terminals, tabLists } = this.host
    const { identity } = terminals
    const titleAuthority = tabLists.titles.capture()
    // Compare incarnations against the rebuilt graph before staling proven process identities.
    identity.advanceRendererEpoch()
    authority.status = 'reloading'
    const revision = this.reloads.begin(windowId)
    authority.publishers.markReloading(windowId, revision)
    terminals.setSideEffectConsumerAvailable(false)
    terminals.rememberDetachedLeaves()
    // A null incarnation is safe within one graph diff, but cannot prove a same-id PTY survived a renderer reload.
    for (const [ptyId, retained] of identity.incarnations) {
      if (retained.incarnationId === null) {
        terminals.invalidateIncarnationHandle(ptyId)
      }
    }
    identity.clearHandles()
    identity.clearLeafBindings()
    // Preserve CLI handles and incarnation waiters across reload; graph adoption may rejoin the same PTY.
    terminals.refreshWritable()
    tabLists.titles.republishChanges(titleAuthority)
    this.host.focus.notify()
    return revision
  }

  markRendererReloadCancelled(windowId: number, fence: RuntimeRendererReloadFence): boolean {
    const wasReady = this.host.authority.status === 'ready'
    const restored = this.cancelReload(windowId, fence)
    this.host.reloadCancelled(wasReady, restored)
    return restored
  }

  private cancelReload(windowId: number, fence: RuntimeRendererReloadFence): boolean {
    const { authority, terminals, tabLists } = this.host
    const publisher = authority.publishers.get(windowId)
    if (publisher && publisher.status === 'reloading' && authority.status === 'ready') {
      return this.host.focus.afterChange(
        authority.publishers.cancelSecondaryReload(publisher, fence)
      )
    }
    if (
      windowId !== authority.windowId ||
      authority.status !== 'reloading' ||
      !this.reloads.settle(fence.revision, 'cancelled')
    ) {
      return false
    }
    if (fence.recovery === 'headless' && authority.shouldRestoreHeadless(windowId)) {
      this.headlessFallback.restore()
      return false
    }
    if (fence.recovery === 'renderer') {
      const titleAuthority = tabLists.titles.capture()
      const restoresPublishedInventory = tabLists.inventory.wasPublishedAt(
        terminals.identity.rendererGraphEpoch - 1
      )
      authority.status = 'ready'
      authority.publishers.markReady(windowId)
      terminals.setSideEffectConsumerAvailable(true)
      for (const leaf of terminals.identity.leaves.values()) {
        terminals.adoptPreAllocatedHandle(leaf)
      }
      terminals.reconcileIncarnationHandles()
      terminals.refreshWritable()
      if (restoresPublishedInventory) {
        tabLists.inventory.markPublished()
      }
      tabLists.titles.republishChanges(titleAuthority)
      this.host.focus.notify()
      return true
    }
    this.reloads.begin(windowId)
    return false
  }

  markGraphReady(windowId: number): void {
    const wasReady = this.host.authority.status === 'ready'
    this.settleReady(windowId)
    this.host.graphReady(wasReady)
  }

  private settleReady(windowId: number): void {
    const { authority, terminals } = this.host
    const publisher = authority.publishers.markReady(windowId)
    if (windowId !== authority.windowId) {
      if (publisher && authority.status !== 'ready') {
        authority.status = 'ready'
        terminals.setSideEffectConsumerAvailable(true)
        terminals.refreshWritable()
      }
      return
    }
    this.reloads.settleActive('success')
    if (windowId !== HEADLESS_RUNTIME_WINDOW_ID) {
      authority.headlessFallbackAvailable = false
      authority.pendingHeadlessPromotionWindowId = null
    }
    authority.status = 'ready'
    terminals.setSideEffectConsumerAvailable(windowId !== HEADLESS_RUNTIME_WINDOW_ID)
    terminals.refreshWritable()
  }

  markGraphReloadFailed(
    windowId: number,
    _reason: 'renderer-frame-unavailable' | 'renderer-process-gone'
  ): void {
    const { authority } = this.host
    const publisher = authority.publishers.get(windowId)
    if (!publisher && windowId !== authority.windowId) {
      return
    }
    if (authority.publishers.hasOtherReadyDesktop(windowId)) {
      authority.publishers.markFailed(windowId)
      const ready = authority.publishers.pickRemainingDesktop(windowId)
      if (ready) {
        this.dropSecondaryOrPromote(windowId, ready)
      }
      return
    }
    if (windowId !== authority.windowId) {
      return
    }
    if (authority.status === 'ready') {
      this.beginReload(windowId)
    }
    authority.publishers.markFailed(windowId)
    this.reloads.settleActive('failure')
    this.headlessFallback.endReload(windowId)
  }

  markGraphUnavailable(windowId: number): void {
    const { authority, terminals, tabLists } = this.host
    const titleAuthority = tabLists.titles.capture()
    if (authority.isHeadless && windowId === authority.pendingHeadlessPromotionWindowId) {
      authority.pendingHeadlessPromotionWindowId = null
      return
    }
    const hadPublisher = authority.publishers.entries.delete(windowId)
    if (!hadPublisher && windowId !== authority.windowId) {
      return
    }
    const remaining = authority.publishers.pickRemainingDesktop()
    if (remaining) {
      this.dropSecondaryOrPromote(windowId, remaining)
      tabLists.titles.republishChanges(titleAuthority)
      return
    }
    authority.publishers.dropWindowFacts(windowId)
    this.host.startedSurfaces()?.dropWindow(windowId)
    if (windowId !== authority.windowId) {
      for (const worktreeId of this.host.statusReplicas().dropWindow(windowId)) {
        tabLists.republish(worktreeId)
      }
      return
    }
    this.reloads.settleActive('cancelled')
    // Closed windows never republish; serve/main-owned layouts must reclaim the graph (#27292).
    authority.headlessFallbackAvailable = true

    if (authority.shouldRestoreHeadless(windowId)) {
      authority.pendingHeadlessPromotionWindowId = null
      this.headlessFallback.restore()
      tabLists.titles.republishChanges(titleAuthority, this.headlessFallback.republishBrowserTabs())
      this.host.focus.notify()
      return
    }
    // Without an authoritative graph, live-terminal operations must fail closed.
    if (authority.status !== 'unavailable') {
      terminals.identity.advanceRendererEpoch()
    }
    authority.status = 'unavailable'
    terminals.setSideEffectConsumerAvailable(false)
    authority.windowId = null
    terminals.rememberDetachedLeaves()
    for (const [ptyId, handle] of terminals.identity.reverse) {
      if (terminals.identity.incarnations.get(ptyId)?.handle === handle) {
        terminals.identity.unbindPty(ptyId)
      }
    }
    // Keep pre-allocated CLI handles for reconnect adoption.
    this.headlessFallback.clearRendererTerminals()
    this.headlessFallback.releaseUnseededPhoneFrames()
    this.host.statusReplicas().dropWindow(windowId)
    tabLists.titles.republishChanges(titleAuthority, this.headlessFallback.republishBrowserTabs())
    tabLists.releaseSenderHistoryIfUnobserved()
    this.host.focus.notify()
  }

  private handleReloadTimeout(windowId: number): void {
    const { authority } = this.host
    if (windowId !== authority.windowId || authority.status !== 'reloading') {
      return
    }
    this.headlessFallback.endReload(windowId)
  }
}

import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeGraphStatus,
  type RuntimeRendererSyncWindowGraph,
  type RuntimeSyncWindowGraph
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { getRuntimeDesktopSurface } from '../construction/runtime-desktop-surface'
import { AttachedWindowPublishers } from './attached-window-publishers'

export type WindowGraphAuthorityHost = {
  getRendererEpoch(): number
  isFrozenForQuit(): boolean
}

/** Which window's terminal graph this host trusts, and whether that graph can be read now. */
export class WindowGraphAuthority {
  status: RuntimeGraphStatus = 'unavailable'
  windowId: number | null = null
  readonly publishers = new AttachedWindowPublishers()
  headlessFallbackAvailable = false
  /** Unlike the fallback flag, promotion never clears this: a serve host owns its graph for life. */
  servesHeadless = false
  private headlessIsDesktopPlaceholder = false
  pendingHeadlessPromotionWindowId: number | null = null
  rendererGeneration: string | null = null

  constructor(private readonly host: WindowGraphAuthorityHost) {}

  get isHeadless(): boolean {
    return this.windowId === HEADLESS_RUNTIME_WINDOW_ID
  }

  /** The host published its own graph; `permanent === false` marks a desktop still opening its window. */
  noteHeadlessGraph(permanent?: boolean): void {
    this.headlessFallbackAvailable = true
    if (permanent === false) {
      this.headlessIsDesktopPlaceholder = true
    } else if (!this.headlessIsDesktopPlaceholder) {
      this.servesHeadless = true
    }
    this.rendererGeneration = null
  }

  releaseEndedHeadlessPromotion(): void {
    if (this.isHeadless) {
      this.pendingHeadlessPromotionWindowId = null
    }
  }

  requireLiveWindowId(missingWindowMessage = 'No renderer window available'): number {
    const windowId = this.liveWindowId()
    if (windowId === null) {
      throw new Error(missingWindowMessage)
    }
    return windowId
  }

  liveWindowId(): number | null {
    const surface = getRuntimeDesktopSurface()
    const windowId = this.windowId
    if (windowId !== null && surface.hasWindow(windowId)) {
      return windowId
    }
    for (const candidateId of this.publishers.entries.keys()) {
      if (candidateId !== HEADLESS_RUNTIME_WINDOW_ID && surface.hasWindow(candidateId)) {
        return candidateId
      }
    }
    return null
  }

  isWindowLive(windowId: number | null): boolean {
    const liveWindowId = this.liveWindowId()
    if (liveWindowId === null || liveWindowId === HEADLESS_RUNTIME_WINDOW_ID) {
      return false
    }
    return windowId === null || liveWindowId === windowId
  }

  hasHostWindow(): boolean {
    if (this.windowId !== null && this.windowId !== HEADLESS_RUNTIME_WINDOW_ID) {
      return true
    }
    return this.publishers.entries.size > 0
  }

  assertReady(): void {
    if (this.status !== 'ready') {
      throw new Error('runtime_unavailable')
    }
  }

  captureReadyEpoch(): number {
    this.assertReady()
    return this.host.getRendererEpoch()
  }

  assertStableReady(expectedGraphEpoch: number): void {
    if (this.status !== 'ready' || this.host.getRendererEpoch() !== expectedGraphEpoch) {
      throw new Error('runtime_unavailable')
    }
  }

  /** Null when no window is attached: there is no renderer to fence. A booting or reloading one throws. */
  captureRendererFence(): number | null {
    return this.windowId === null ? null : this.captureReadyEpoch()
  }

  assertRendererFence(fence: number | null): void {
    if (fence !== null) {
      this.assertStableReady(fence)
    } else if (this.windowId !== null) {
      // A window attached mid-operation; its renderer owns the graph again.
      throw new Error('runtime_unavailable')
    }
  }

  shouldRestoreHeadless(windowId: number): boolean {
    return (
      !this.host.isFrozenForQuit() &&
      windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      this.headlessFallbackAvailable
    )
  }

  /** Throws unless this window may publish now; returns the renderer generation its graph names. */
  admitPublisher(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph,
    attachWindow: (windowId: number) => void
  ): string | null | undefined {
    if (
      windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      this.isHeadless &&
      this.headlessFallbackAvailable
    ) {
      if (windowId !== this.pendingHeadlessPromotionWindowId) {
        throw new Error('Runtime graph publisher does not match the pending desktop promotion')
      }
      // Accept late healthy graphs after failed promotion restores headless authority.
      attachWindow(windowId)
    }
    if (this.windowId === null) {
      this.windowId = windowId
      if (windowId !== HEADLESS_RUNTIME_WINDOW_ID) {
        this.publishers.ensure(windowId)
      }
    }
    const isAuthoritative = windowId === this.windowId
    let publisher = this.publishers.get(windowId)
    if (!isAuthoritative && !publisher) {
      throw new Error('Runtime graph publisher does not match the authoritative window')
    }
    if (isAuthoritative && windowId !== HEADLESS_RUNTIME_WINDOW_ID && !publisher) {
      publisher = this.publishers.ensure(windowId)
    }
    const rendererGeneration =
      windowId === HEADLESS_RUNTIME_WINDOW_ID
        ? null
        : 'rendererGeneration' in graph && typeof graph.rendererGeneration === 'string'
          ? graph.rendererGeneration
          : undefined
    const priorGeneration =
      publisher?.rendererGeneration ?? (isAuthoritative ? this.rendererGeneration : null)
    const publisherStatus = publisher ? publisher.status : this.status
    if (
      typeof rendererGeneration === 'string' &&
      rendererGeneration === priorGeneration &&
      (publisherStatus !== 'ready' || this.status !== 'ready')
    ) {
      throw new Error('Runtime graph publisher belongs to a superseded renderer generation')
    }
    return rendererGeneration
  }

  /** Records the installed graph's generation; returns the epoch its agent statuses belong to. */
  recordGeneration(
    windowId: number,
    isAuthoritative: boolean,
    rendererGeneration: string | null | undefined
  ): string | null {
    this.publishers.recordGeneration(this.publishers.get(windowId), rendererGeneration)
    if (isAuthoritative && rendererGeneration !== undefined) {
      this.rendererGeneration = rendererGeneration
    }
    return (
      rendererGeneration ??
      (isAuthoritative
        ? this.rendererGeneration
        : (this.publishers.get(windowId)?.rendererGeneration ?? null))
    )
  }

  /** The window's reported grid sizes, or null when this graph reports none of its own. */
  recordGrids(
    windowId: number,
    graph: RuntimeSyncWindowGraph,
    republishedByMain?: boolean
  ): Pick<
    RuntimeSyncWindowGraph,
    'terminalGroupGridSizes' | 'singleGroupWorkspaceGridSize'
  > | null {
    if (republishedByMain || !this.publishers.recordGrids(windowId, graph)) {
      return null
    }
    return {
      terminalGroupGridSizes: this.publishers.grids.byGroupId,
      singleGroupWorkspaceGridSize: this.publishers.grids.singleGroupFor(
        this.windowId,
        this.windowId
      )
    }
  }
}

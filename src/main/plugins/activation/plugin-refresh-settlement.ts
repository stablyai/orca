export type PluginDiscoveryCompletedEvent = {
  readonly scanId: number
  readonly enabled: boolean
  readonly enablementRevision: number
}

export class PluginDiscoveryTracker {
  private latestEnqueuedScanId = 0
  private lastEnabled: boolean | undefined
  private enablementRevision = 0
  private currentDiscovery: PluginDiscoveryCompletedEvent | null = null
  private readonly listeners = new Set<(event: PluginDiscoveryCompletedEvent) => void>()

  readonly getLatestEnqueuedScanId = (): number => this.latestEnqueuedScanId

  readonly getCurrentDiscovery = (): PluginDiscoveryCompletedEvent | null => this.currentDiscovery

  allocateScanId(enabled: boolean): number {
    this.latestEnqueuedScanId += 1
    if (enabled !== this.lastEnabled) {
      this.lastEnabled = enabled
      this.enablementRevision = this.latestEnqueuedScanId
      this.currentDiscovery = null
    }
    return this.latestEnqueuedScanId
  }

  readonly subscribe = (listener: (event: PluginDiscoveryCompletedEvent) => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  recordCompleted(scanId: number, enabled: boolean): void {
    // The queue still reconciles off → on in order, but only the current transition can start work.
    if (scanId < this.enablementRevision) {
      return
    }
    const event = { scanId, enabled, enablementRevision: this.enablementRevision }
    this.currentDiscovery = event
    for (const listener of this.listeners) {
      listener(event)
    }
  }
}

export async function waitForPluginRefreshSettlement(
  getCurrent: () => Promise<void>
): Promise<void> {
  while (true) {
    const pending = getCurrent()
    await pending.catch(() => undefined)
    if (pending === getCurrent()) {
      return
    }
  }
}

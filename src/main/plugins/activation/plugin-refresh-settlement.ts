export type PluginDiscoveryCompletedEvent = { readonly scanId: number; readonly enabled: boolean }

export class PluginDiscoveryTracker {
  private latestEnqueuedScanId = 0
  private lastDiscovery: PluginDiscoveryCompletedEvent | null = null
  private readonly listeners = new Set<(event: PluginDiscoveryCompletedEvent) => void>()

  readonly getLatestEnqueuedScanId = (): number => this.latestEnqueuedScanId

  readonly getLastDiscovery = (): PluginDiscoveryCompletedEvent | null => this.lastDiscovery

  allocateScanId(): number {
    this.latestEnqueuedScanId += 1
    return this.latestEnqueuedScanId
  }

  readonly subscribe = (listener: (event: PluginDiscoveryCompletedEvent) => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  recordCompleted(scanId: number, enabled: boolean): void {
    const event = { scanId, enabled }
    this.lastDiscovery = event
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

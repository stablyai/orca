export type PluginDiscoveryCompletedEvent = { generation: number; enabled: boolean }

export class PluginDiscoveryTracker {
  private generation = 0
  private enabledGeneration = 0
  private readonly listeners = new Set<(event: PluginDiscoveryCompletedEvent) => void>()

  readonly getGeneration = (): number => this.generation

  readonly getEnabledGeneration = (): number => this.enabledGeneration

  subscribe(listener: (event: PluginDiscoveryCompletedEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  recordCompleted(enabled: boolean): void {
    this.generation += 1
    if (enabled) {
      this.enabledGeneration = this.generation
    }
    const event = { generation: this.generation, enabled }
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

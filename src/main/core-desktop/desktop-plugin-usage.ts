import type { PluginUsageReading } from '../../shared/plugins/contributions/plugin-usage-provider-contribution'
import type { PluginUsageProviderState } from '../plugins/usage/plugin-usage-provider-state'

type UsageListener = (readings: PluginUsageReading[]) => void

// Paired clients can subscribe before the desktop starts its first plugin worker.
export class DesktopPluginUsage {
  private readonly listeners = new Set<UsageListener>()
  private source?: Pick<PluginUsageProviderState, 'snapshot' | 'onChanged'>
  private unsubscribe?: () => void

  bind(source?: Pick<PluginUsageProviderState, 'snapshot' | 'onChanged'>): void {
    if (this.source === source) {
      return
    }
    this.unsubscribe?.()
    this.source = source
    this.unsubscribe = source?.onChanged((readings) => this.publish(readings))
    this.publish(this.snapshot())
  }

  snapshot(): PluginUsageReading[] {
    return this.source?.snapshot() ?? []
  }

  onChanged(listener: UsageListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private publish(readings: PluginUsageReading[]): void {
    for (const listener of this.listeners) {
      listener(readings)
    }
  }
}

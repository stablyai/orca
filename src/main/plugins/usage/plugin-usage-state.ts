import type {
  PluginUsageProviderContribution,
  PluginUsageReading,
  PluginUsageReport
} from '#shared/plugins/contributions/plugin-usage-provider-contribution'

type Entry = {
  pluginKey: string
  reading: PluginUsageReading
  dispose(): void
}

const MAX_READINGS = 64

/** Transient desktop readings, owned by the publishing worker rather than the plugin install. */
export class PluginUsageState {
  private readonly entries = new Map<string, Entry>()
  private readonly listeners = new Set<(readings: PluginUsageReading[]) => void>()

  publish(
    pluginKey: string,
    declared: readonly PluginUsageProviderContribution[],
    report: PluginUsageReport,
    lifetime: AbortSignal
  ): boolean {
    const provider = declared.find(({ id }) => id === report.id)
    const key = `${pluginKey}/${report.id}`
    const previous = this.entries.get(key)
    if (!provider || lifetime.aborted || (!previous && this.entries.size >= MAX_READINGS)) {
      return false
    }
    const reading = { key, title: provider.title, usedPercent: report.usedPercent }
    const expire = () => {
      entry.dispose()
      if (this.entries.get(key) === entry) {
        this.entries.delete(key)
        this.emit()
      }
    }
    const timer = setTimeout(expire, report.ttlMs)
    timer.unref?.()
    const entry = {
      pluginKey,
      reading,
      dispose: () => {
        clearTimeout(timer)
        lifetime.removeEventListener('abort', expire)
      }
    }
    previous?.dispose()
    this.entries.set(key, entry)
    lifetime.addEventListener('abort', expire, { once: true })
    if (
      previous?.reading.usedPercent !== reading.usedPercent ||
      previous.reading.title !== reading.title
    ) {
      this.emit()
    }
    return true
  }

  prune(approved: (pluginKey: string) => boolean): void {
    let changed = false
    for (const [key, entry] of this.entries) {
      if (!approved(entry.pluginKey)) {
        entry.dispose()
        this.entries.delete(key)
        changed = true
      }
    }
    if (changed) {
      this.emit()
    }
  }

  snapshot(): PluginUsageReading[] {
    return [...this.entries.values()].map(({ reading }) => reading)
  }

  onChanged(listener: (readings: PluginUsageReading[]) => void): void {
    this.listeners.add(listener)
  }

  private emit(): void {
    const readings = this.snapshot()
    for (const listener of this.listeners) {
      listener(readings)
    }
  }
}

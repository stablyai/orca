import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { pluginApprovedRevision } from '../workers/worker-admission/plugin-resident-worker'

/** Hook runs Orca went on without since it started, per plugin revision, so an update starts at zero. */
export class PluginHookSkips {
  private readonly skips = new Map<string, { revision: string; count: number }>()

  constructor(private readonly onFirstSkip: () => void) {}

  add(plugin: ValidDiscoveredPlugin): void {
    const count = this.count(plugin) + 1
    this.skips.set(plugin.pluginKey, { revision: pluginApprovedRevision(plugin), count })
    // Only once: a change notice reloads every plugin list, and a broken hook can fail constantly.
    if (count === 1) {
      this.onFirstSkip()
    }
  }

  count(plugin: ValidDiscoveredPlugin): number {
    const entry = this.skips.get(plugin.pluginKey)
    return entry?.revision === pluginApprovedRevision(plugin) ? entry.count : 0
  }
}

import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { pluginApprovedRevision } from '../workers/worker-admission/plugin-resident-worker'

/** Hook runs Orca went on without since it started, per plugin revision, so an update starts at zero. */
export class PluginHookSkips {
  private readonly skips = new Map<string, { revision: string; count: number }>()

  add(plugin: ValidDiscoveredPlugin): void {
    this.skips.set(plugin.pluginKey, {
      revision: pluginApprovedRevision(plugin),
      count: this.count(plugin) + 1
    })
  }

  count(plugin: ValidDiscoveredPlugin): number {
    const entry = this.skips.get(plugin.pluginKey)
    return entry?.revision === pluginApprovedRevision(plugin) ? entry.count : 0
  }
}

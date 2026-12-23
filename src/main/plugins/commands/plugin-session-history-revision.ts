import { createHash } from 'node:crypto'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { pluginApprovedRevision } from '../workers/worker-admission/plugin-resident-worker'

export function pluginSessionHistoryRevision(plugin: ValidDiscoveredPlugin): string | undefined {
  // Dev consent deliberately survives worker edits, even ones missed by the watcher.
  if (plugin.isDev && !plugin.devRevision) {
    return undefined
  }
  // The approved revision contains the plugin's root path. Only its digest may leave main.
  return createHash('sha256')
    .update(plugin.pluginKey)
    .update('\0')
    .update(pluginApprovedRevision(plugin))
    .digest('hex')
}

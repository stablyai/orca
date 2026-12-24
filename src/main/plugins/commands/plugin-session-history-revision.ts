import { createHash } from 'node:crypto'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { pluginApprovedRevision } from '../workers/worker-admission/plugin-resident-worker'

export function pluginSessionHistoryRevision(plugin: ValidDiscoveredPlugin): string | undefined {
  // A cold worker can import a dev edit before discovery publishes its new revision.
  if (plugin.isDev || !plugin.contentHash) {
    return undefined
  }
  // The approved revision contains the plugin's root path. Only its digest may leave main.
  return createHash('sha256')
    .update(plugin.pluginKey)
    .update('\0')
    .update(pluginApprovedRevision(plugin))
    .digest('hex')
}

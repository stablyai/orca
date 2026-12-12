import type { HostChatActivity } from '../../../shared/plugins/contributions/plugin-chat-activity'
import type { ValidDiscoveredPlugin, DiscoveredPlugin } from '../discovery/plugin-discovery'
import type { PluginService } from '../plugin-service'

// Resolve the assigned host name, since a user's own server can already occupy the declared one.
export async function chatServerNames(
  discovered: readonly DiscoveredPlugin[],
  service: Pick<PluginService, 'isApprovedPlugin'>
) {
  if (
    !discovered.some(
      (plugin) =>
        'manifest' in plugin &&
        plugin.chatActivity?.tools.length &&
        service.isApprovedPlugin(plugin)
    )
  ) {
    return undefined
  }
  const { readPluginServerNames } = await import('../../mcp-servers/mcp-host-list-file-reads')
  return readPluginServerNames()
}

export function chatActivityForHost(
  plugin: ValidDiscoveredPlugin,
  names: ReadonlyMap<string, string> | undefined
): HostChatActivity | undefined {
  const activity = plugin.chatActivity
  if (!activity) {
    return undefined
  }
  return {
    ...activity,
    source: plugin.manifest.id,
    tools: activity.tools.flatMap((row) => {
      const server = names?.get(row.server)
      return server ? [{ ...row, server }] : []
    })
  }
}

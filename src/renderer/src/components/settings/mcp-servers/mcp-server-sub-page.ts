import { translate } from '@/i18n/i18n'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { SettingsNavigationTarget } from '../navigation/settings-navigation-types'
import { MCP_SERVERS_ORCA_CLOUD_ANCHOR } from '../orca-cloud/orca-cloud-settings-anchors'

/**
 * Settings › MCP servers › one server's page, on the host it was opened for (its environment id, null
 * for this computer); `title` fills in once the server is read. `enterKey`: opened from the list's
 * Enter key action, so the page goes straight to Headers once its details load.
 */
export type McpServerSubPage = {
  id: string
  title: string
  host: string | null
  enterKey?: true
}

export function mcpServerSubPageFromNavigation(
  target: Pick<SettingsNavigationTarget, 'sectionId' | 'hostScope' | 'intent'>,
  fallbackHost: RuntimeClientTarget
): McpServerSubPage | null {
  const id = target.sectionId
  // The Orca Cloud part's anchor is a place on the list, not a server.
  if (!id || id === MCP_SERVERS_ORCA_CLOUD_ANCHOR) {
    return null
  }
  return {
    id,
    title: translate('settings.mcpServers.serverFallbackTitle', 'MCP server'),
    host: runtimeTargetEnvironmentId(target.hostScope ?? fallbackHost),
    ...(target.intent === 'enter-mcp-key' ? { enterKey: true } : {})
  }
}

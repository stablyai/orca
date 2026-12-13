import { useAppStore } from '@/store/index'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Opens Settings › MCP servers, keeping the host picker scope unless a host is specified. */
export function openMcpServersSettings(
  hostScope?: RuntimeClientTarget,
  serverId?: string,
  options?: { enterKey?: boolean }
): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  openSettingsTarget({
    pane: 'mcp-servers',
    repoId: null,
    ...(hostScope ? { hostScope } : {}),
    ...(serverId ? { sectionId: serverId } : {}),
    ...(serverId && options?.enterKey ? { intent: 'enter-mcp-key' } : {})
  })
  openSettingsPage()
}

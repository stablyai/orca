import type { RuntimeMobileSessionTabsSnapshot } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { PluginFocusedTab } from '../workers/host-api/plugin-workspace-projection'

/**
 * The tab the desktop window last published as active in a workspace. Why the published
 * snapshot: the window sends it on every tab switch, while the saved session can lag minutes.
 * Undefined when no window published the workspace (a paired host's, or before the first sync).
 */
export function pluginFocusedTab(
  snapshot: RuntimeMobileSessionTabsSnapshot | undefined,
  readChatRecord: (orcaSessionId: string) => Pick<AgentSessionRecord, 'providerHandleChain'> | null
): PluginFocusedTab | undefined {
  if (!snapshot) {
    return undefined
  }
  const tab = snapshot.activeTabId
    ? snapshot.tabs.find((candidate) => candidate.id === snapshot.activeTabId)
    : undefined
  if (tab?.type === 'agent-session') {
    const head = readChatRecord(tab.sessionId)?.providerHandleChain
    const providerSessionId = head && agentSessionProviderHandleChainHead(head)?.handle.nativeId
    return {
      kind: 'chat',
      orcaSessionId: tab.sessionId,
      agent: tab.agent,
      ...(providerSessionId ? { providerSessionId } : {})
    }
  }
  if (tab?.type === 'terminal') {
    return {
      kind: 'terminal',
      paneKey: `${tab.parentTabId}:${tab.leafId}`,
      ...(tab.launchAgent ? { launchAgent: tab.launchAgent } : {})
    }
  }
  return { kind: 'other' }
}

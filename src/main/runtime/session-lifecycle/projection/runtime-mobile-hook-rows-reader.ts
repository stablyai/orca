import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { indexAgentStatusRowsByPaneKey } from '../../../agent-hooks/runtime/agent-status-pane-index'
import type { RuntimeMobileSessionProjectionHost } from './runtime-mobile-session-projection-contract'

/** Memoized per-pass pane hook row lookup; falls back to indexing the full snapshot for embedders without a direct getter. */
export function createHookRowsForPaneReader(
  host: Pick<
    RuntimeMobileSessionProjectionHost,
    'getProviderSessionRows' | 'getProviderSessionSnapshot'
  >
): (paneKey: string) => AgentStatusIpcPayload[] {
  let hookRowsByPaneKey: Map<string, AgentStatusIpcPayload[]> | null = null
  const hookRowsForPane = new Map<string, AgentStatusIpcPayload[]>()
  return (paneKey: string): AgentStatusIpcPayload[] => {
    const cached = hookRowsForPane.get(paneKey)
    if (cached) {
      return cached
    }
    const direct = host.getProviderSessionRows(paneKey)
    if (direct) {
      hookRowsForPane.set(paneKey, direct)
      return direct
    }
    hookRowsByPaneKey ??= indexAgentStatusRowsByPaneKey(host.getProviderSessionSnapshot())
    const rows = hookRowsByPaneKey.get(paneKey) ?? []
    hookRowsForPane.set(paneKey, rows)
    return rows
  }
}

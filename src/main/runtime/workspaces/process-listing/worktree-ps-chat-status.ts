import {
  agentSessionLeaseIsReleased,
  agentSessionLeasePossiblyWriting
} from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionSleepFields } from '#shared/agent-session/view/agent-session-status-slept-at'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'

export function worktreePsChatStatus(host: StructuredAgentSessionHost | null) {
  if (!host?.readStatusSummary) {
    return undefined
  }
  return (id: string, workspaceId: string): AgentSessionSleepFields | undefined => {
    const summary = host.readStatusSummary(id)
    if (summary || host.hasSession(id) || host.reads.agentRunning(id)) {
      return summary
    }
    const store = host.deps.store
    const record = store.getRecord(id)
    if (
      record?.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      record.location.workspaceId !== workspaceId
    ) {
      return undefined
    }
    // Saved tabs can precede their first status after restart or outlive their last on close.
    const canUseRecord =
      store.isSessionTabRetired(id) ||
      (store.getSessionTabId(id) !== null &&
        agentSessionLeaseIsReleased(record.lease) &&
        !agentSessionLeasePossiblyWriting(record.lease))
    return canUseRecord ? { sleptAt: record.sleptAt } : undefined
  }
}

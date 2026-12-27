import type { AgentSessionSleepFields } from '../../../../shared/agent-session/view/agent-session-status-slept-at'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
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
    // A closed chat loses its published status before its saved tab necessarily disappears.
    const store = host.deps.store
    const record = store.isSessionTabRetired(id) ? store.getRecord(id) : null
    return record?.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
      record.location.workspaceId === workspaceId
      ? { sleptAt: record.sleptAt }
      : undefined
  }
}

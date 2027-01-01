import { removePaneKeys } from '@/store/slices/agent-status/pane-authority/agent-status-pane-keyed-records'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { resumableAgentOf } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'

/** Drops this client's saved records of conversations the host saw their users end: a mirrored
 *  pane's exit reaches the client only as the host's mark, and the record would hand the host
 *  that conversation back after it lost its own state (#9827). Null when nothing changes. */
export function withoutRetiredResumeRecords(
  records: Readonly<Record<string, SleepingAgentSessionRecord>> | undefined,
  statuses: ReadonlyMap<string, AgentStatusEntry>
): Record<string, SleepingAgentSessionRecord> | null {
  if (!records) {
    return null
  }
  const retired = new Set<string>()
  for (const [paneKey, status] of statuses) {
    const record = status.resumeRetired ? records[paneKey] : undefined
    // A typed agent's status names no agent once its shell is back; its session still names it.
    if (
      record &&
      (status.agentType === undefined ||
        record.agent === resumableAgentOf(status.agentType, status.harness)) &&
      agentProviderSessionsEqual(record.agent, record.providerSession, status.providerSession)
    ) {
      retired.add(paneKey)
    }
  }
  return retired.size > 0 ? removePaneKeys({ ...records }, retired) : null
}

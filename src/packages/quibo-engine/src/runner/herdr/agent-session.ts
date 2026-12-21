import type { createSessionRecords, SessionRecord } from '../orca/session-records'
import { readClaudeReport, type RunReport } from './claude-transcript'
import type { AgentRow } from './herdr-cli'

/** Kept on disk while the agent is alive, for a report on one that exits early. */
export async function rememberAgentSession(
  records: ReturnType<typeof createSessionRecords>,
  record: SessionRecord,
  agent: AgentRow
): Promise<void> {
  const seen = agent.agent_session
  if (!seen || seen.value === record.agentSession?.value) {
    return
  }
  record.agentSession = seen
  const latest = await records.read(record.id)
  if (latest) {
    await records.write({ ...latest, agentSession: seen })
  }
}

export async function reportOf(record: SessionRecord): Promise<RunReport> {
  const session = record.agentSession
  return session?.agent === 'claude'
    ? readClaudeReport(session.value, record.workspacePath)
    : { summary: '', cost: 0 }
}

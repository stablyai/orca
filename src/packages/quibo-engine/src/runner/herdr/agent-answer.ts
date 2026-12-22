import type { AnswerState, SessionState } from '../../contracts'
import type { createSessionRecords, SessionRecord } from '../orca/session-records'
import { asksSomethingElse } from '../waiting-agent'
import { rememberAgentSession, reportOf } from './agent-session'
import type { AgentRow } from './herdr-cli'

export async function answerOf(
  records: ReturnType<typeof createSessionRecords>,
  record: SessionRecord,
  { state, agent }: { state: SessionState; agent?: AgentRow }
): Promise<AnswerState> {
  if (!agent) {
    return state === 'dead' ? 'gone' : 'waiting'
  }
  await rememberAgentSession(records, record, agent)
  const { summary, pending, interrupted } = await reportOf(record)
  switch (agent.agent_status) {
    case 'working':
      return 'moved-on'
    case 'done':
    case 'idle':
      // An interrupted agent has not been told how to go on.
      return interrupted ? 'waiting' : 'moved-on'
    case 'blocked':
      return asksSomethingElse(record, { lastAssistantMessage: summary, ...pending })
        ? 'moved-on'
        : 'waiting'
    default:
      return 'waiting'
  }
}

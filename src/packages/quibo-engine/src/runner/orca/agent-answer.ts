import type { AnswerState, SessionState } from '../../contracts'
import { asksSomethingElse } from '../waiting-agent'
import type { AgentRow } from './orca-cli'
import type { SessionRecord } from './session-records'
import { agentOf } from './session-view'

/** `worktrees` is null while Orca cannot be reached. */
export function answerOf(
  state: SessionState,
  worktrees: { worktreeId: string; agents: AgentRow[] }[] | null,
  record: SessionRecord
): AnswerState {
  const agent = worktrees && agentOf(worktrees, record)
  // An interrupted agent has not been told how to go on.
  if (agent?.state === 'working' || (agent?.state === 'done' && !agent.interrupted)) {
    return 'moved-on'
  }
  if (state === 'dead') {
    return worktrees ? 'gone' : 'waiting'
  }
  const asks = agent?.state === 'blocked' || agent?.state === 'waiting'
  return asks && asksSomethingElse(record, agent) ? 'moved-on' : 'waiting'
}

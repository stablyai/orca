import { isStructuredAgentSessionStartFailureRow } from '#shared/agent-session/failures/structured-agent-session-start-failure-row-key'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'

/** Whether the chat's newest status row already says why the agent did not start. */
export async function structuredAgentSessionStartFailureSaid(
  journal: Pick<AgentSessionJournal, 'reads'>
): Promise<boolean> {
  let newest: string | undefined
  await journal.reads.visitItems({ kinds: ['status'], outputs: 'preview' }, (itemId) => {
    newest = itemId
  })
  return newest !== undefined && isStructuredAgentSessionStartFailureRow(newest)
}

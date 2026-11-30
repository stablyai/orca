import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'

/** The finished root tool call the rows end on, if nothing is open and its turn still runs: no root
 *  tool still running (a parallel call), no prompt waiting on a person, and no turn that ended or
 *  began after it. Turn and status rows are not output. */
export function seedTool(rows: readonly AgentJournalRenderItem[]): AgentJournalRenderItem | null {
  let newest: AgentJournalRenderItem | null = null
  let turn: AgentJournalRenderItem | null = null
  for (const row of rows) {
    const { body } = row
    if (!isRootAgentJournalItem(row) || body.kind === 'status') {
      continue
    }
    if (body.kind === 'turn') {
      turn = !turn || journalRowAfter(row, turn) ? row : turn
      continue
    }
    if (
      (body.kind === 'tool-call' && body.state === 'running') ||
      ((body.kind === 'approval' || body.kind === 'question') &&
        body.resolution.state === 'pending')
    ) {
      return null
    }
    if (!newest || journalRowAfter(row, newest)) {
      newest = row
    }
  }
  if (newest?.body.kind !== 'tool-call' || !turn || turn.body.kind !== 'turn') {
    return null
  }
  return turn.body.state === 'running' && journalRowAfter(newest, turn) ? newest : null
}

/** Journal order (where a row was created): its sequence, then its place in that batch. */
export function journalRowAfter(
  row: AgentJournalRenderItem,
  than: AgentJournalRenderItem
): boolean {
  return row.sequence !== than.sequence
    ? row.sequence > than.sequence
    : (row.sequenceIndex ?? 0) > (than.sequenceIndex ?? 0)
}

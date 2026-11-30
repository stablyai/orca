import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'

/** The finished root tool call the rows end on, if nothing is open: no root tool still running (a
 *  parallel call) and no prompt waiting on a person. Turn and status rows are not output. */
export function seedTool(rows: readonly AgentJournalRenderItem[]): AgentJournalRenderItem | null {
  let newest: AgentJournalRenderItem | null = null
  for (const row of rows) {
    const { body } = row
    if (!isRootAgentJournalItem(row) || body.kind === 'turn' || body.kind === 'status') {
      continue
    }
    if (
      (body.kind === 'tool-call' && body.state === 'running') ||
      ((body.kind === 'approval' || body.kind === 'question') &&
        body.resolution.state === 'pending')
    ) {
      return null
    }
    if (!newest || later(row, newest)) {
      newest = row
    }
  }
  return newest?.body.kind === 'tool-call' ? newest : null
}

/** Journal order: the row's sequence, then its place in that sequence's batch. */
function later(row: AgentJournalRenderItem, than: AgentJournalRenderItem): boolean {
  return row.sequence !== than.sequence
    ? row.sequence > than.sequence
    : (row.sequenceIndex ?? 0) > (than.sequenceIndex ?? 0)
}

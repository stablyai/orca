import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentSessionLatestTurn } from '../../../../../shared/agent-session/agent-session-wire'

export type ChatJournalTail = {
  rows: readonly AgentJournalRenderItem[]
  latestTurn: AgentSessionLatestTurn | null
}

/** The finished root tool call the rows end on, if nothing is open and its turn is the latest and
 *  still runs: no root tool still running (a parallel call) and no prompt waiting on a person. Turn
 *  and status rows are not output. */
export function seedTool({ rows, latestTurn }: ChatJournalTail): AgentJournalRenderItem | null {
  let newest: AgentJournalRenderItem | null = null
  for (const row of rows) {
    const { body } = row
    if (!isRootAgentJournalItem(row) || body.kind === 'status' || body.kind === 'turn') {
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
  const scope = newest?.turnScope
  return newest?.body.kind === 'tool-call' &&
    latestTurn?.turn.state === 'running' &&
    scope?.kind === 'turn' &&
    scope.turnItemId === latestTurn.itemId
    ? newest
    : null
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

import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentSessionLatestTurn } from '../../../../../shared/agent-session/agent-session-wire'

export type ChatJournalTail = {
  rows: readonly AgentJournalRenderItem[]
  latestTurn: AgentSessionLatestTurn | null
}

/** A journal row's identity and place: all a stall needs, not its payload. */
export type JournalRowRef = { itemId: string; sequence: number; sequenceIndex?: number }

export function journalRowRef({ itemId, sequence, sequenceIndex }: JournalRowRef): JournalRowRef {
  return { itemId, sequence, ...(sequenceIndex !== undefined ? { sequenceIndex } : {}) }
}

export type ChatJournalSeed = {
  /** The finished root tool call the rows end on, if nothing is open and its turn is the latest
   *  and still runs. */
  tool: JournalRowRef | null
  /** Root tool calls still running and prompts waiting on a person: tool or human time. */
  open: string[]
}

/** Turn and status rows are not output. */
export function seedChatWatch({ rows, latestTurn }: ChatJournalTail): ChatJournalSeed {
  let newest: AgentJournalRenderItem | null = null
  const open: string[] = []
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
      open.push(row.itemId)
    }
    if (!newest || journalRowAfter(row, newest)) {
      newest = row
    }
  }
  const scope = newest?.turnScope
  const seeds =
    open.length === 0 &&
    newest?.body.kind === 'tool-call' &&
    latestTurn?.turn.state === 'running' &&
    scope?.kind === 'turn' &&
    scope.turnItemId === latestTurn.itemId
  return { tool: seeds && newest ? journalRowRef(newest) : null, open }
}

/** Journal order (where a row was created): its sequence, then its place in that batch. */
export function journalRowAfter(row: JournalRowRef, than: JournalRowRef): boolean {
  return row.sequence !== than.sequence
    ? row.sequence > than.sequence
    : (row.sequenceIndex ?? 0) > (than.sequenceIndex ?? 0)
}

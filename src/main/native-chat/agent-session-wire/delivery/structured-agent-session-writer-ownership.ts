import { createHash, randomUUID } from 'node:crypto'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionQueuedMessage } from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { isLocalBotQueue } from './structured-agent-session-queued-gate'

type Cards = AgentSessionQueuedMessage[]

// A renewed owner must publish a fresh view even if no edit moved the journal revision.
const views = new WeakMap<
  SqlAgentSessionJournal,
  {
    generation: string
    lists: WeakMap<Cards, Cards>
  }
>()

export function hasWriterOwner(
  journal: SqlAgentSessionJournal,
  deps: Pick<StructuredAgentSessionHostDeps, 'isBotHome'>,
  record: AgentSessionRecord | null
): boolean {
  let owned = false
  try {
    owned =
      !!record &&
      record.sessionId === journal.identity.sessionId &&
      record.location.workspaceId === journal.identity.workspaceId &&
      record.location.executionHostId === journal.identity.hostId &&
      isLocalBotQueue(deps, record)
    return owned
  } finally {
    // A failed lookup must also invalidate outstanding confirmations.
    if (!owned) {
      views.delete(journal)
    }
  }
}

function displayedRevision(generation: string, revision: string) {
  return `v1.${createHash('sha256').update(generation).update(revision).digest('hex')}`
}

export function matchesWriterRevision(
  journal: SqlAgentSessionJournal,
  revision: string,
  displayed: string
): boolean {
  const view = views.get(journal)
  return !!view && displayed === displayedRevision(view.generation, revision)
}

export function localWriterCards(journal: SqlAgentSessionJournal, cards: Cards): Cards {
  let view = views.get(journal)
  if (!view) {
    view = { generation: randomUUID(), lists: new WeakMap() }
    views.set(journal, view)
  }
  const cached = view.lists.get(cards)
  if (cached) {
    return cached
  }
  const { generation } = view
  const published = cards.map((card) =>
    card.retryRevision
      ? { ...card, retryRevision: displayedRevision(generation, card.retryRevision) }
      : card
  )
  view.lists.set(cards, published)
  return published
}

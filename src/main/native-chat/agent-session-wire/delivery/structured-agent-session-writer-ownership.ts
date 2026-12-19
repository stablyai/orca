import { createHash, randomUUID } from 'node:crypto'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionQueuedMessage } from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { AgentSessionSubscribers } from '../publication/subscribers/structured-agent-session-subscribers'
import { isLocalBotQueue } from './structured-agent-session-queued-gate'

type Cards = AgentSessionQueuedMessage[]

export type BotHomeCatalog = {
  /** Bot home previews skip quiet answers. Missing lookups cannot attest an ordinary origin. */
  isBotHome?: (workspaceId: string) => boolean
  /** A catalog write may change retry eligibility without a journal commit. */
  onBotHomesChanged?: (listener: () => void) => () => void
}

const publishedOwners = new WeakMap<SqlAgentSessionJournal, boolean>()

// A renewed owner must publish a fresh view even if no edit moved the journal revision.
const views = new WeakMap<
  SqlAgentSessionJournal,
  {
    generation: string
    lists: WeakMap<Cards, Cards>
  }
>()

function sameWorkspace(
  journal: SqlAgentSessionJournal,
  record: AgentSessionRecord | null
): record is AgentSessionRecord {
  return (
    !!record &&
    record.sessionId === journal.identity.sessionId &&
    record.location.workspaceId === journal.identity.workspaceId &&
    record.location.executionHostId === journal.identity.hostId
  )
}

/** Only the original admission can establish that this was a non-Bot workspace. */
export function isOrdinaryAdmission(
  journal: SqlAgentSessionJournal,
  deps: BotHomeCatalog,
  record: AgentSessionRecord | null
): boolean {
  return sameWorkspace(journal, record) && deps.isBotHome?.(record.location.workspaceId) === false
}

export function hasWriterOwner(
  journal: SqlAgentSessionJournal,
  deps: BotHomeCatalog,
  record: AgentSessionRecord | null
): boolean {
  let owned = false
  try {
    owned = sameWorkspace(journal, record) && isLocalBotQueue(deps, record)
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

export function localWriterCards(
  journal: SqlAgentSessionJournal,
  deps: BotHomeCatalog,
  record: AgentSessionRecord | null,
  cards: Cards | undefined
): Cards | undefined {
  if (!cards) {
    publishedOwners.delete(journal)
    return
  }
  const owned = hasWriterOwner(journal, deps, record)
  publishedOwners.set(journal, owned)
  if (!owned) {
    return
  }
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

export function watchWriterOwners(
  deps: BotHomeCatalog & {
    store: Pick<AgentSessionRecordStore, 'getRecord'>
    logger: StructuredAgentSessionLogger
  },
  sessions: ReadonlyMap<string, { journal: SqlAgentSessionJournal }>,
  subscribers: Pick<AgentSessionSubscribers, 'deliverFrames'>
) {
  return deps.onBotHomesChanged?.(() => {
    for (const [sessionId, { journal }] of sessions) {
      const previous = publishedOwners.get(journal)
      if (previous === undefined) {
        continue
      }
      try {
        // Invalidate immediately, even when loss and restoration share a delivery turn.
        const owned = hasWriterOwner(journal, deps, deps.store.getRecord(sessionId))
        if (previous !== owned || (owned && !views.has(journal))) {
          publishedOwners.set(journal, owned)
          subscribers.deliverFrames(sessionId, journal)
        }
      } catch (error) {
        views.delete(journal)
        deps.logger.warn('Refreshing the writer retry queue failed', {
          scope: 'journal-delivery',
          sessionId,
          error
        })
      }
    }
  })
}

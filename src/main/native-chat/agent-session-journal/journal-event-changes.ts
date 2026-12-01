import type { JournalDomainEventChanges } from './journal-domain-schema'
import type { JournalFindPage, JournalFindPageRequest } from './journal-find-contract'
import type { JournalSqlScope } from './journal-sql-scope'

const CHANGE_EVENTS_PER_PAGE = 64

export function readJournalEventChanges(json: string): JournalDomainEventChanges | null {
  let changes: JournalDomainEventChanges
  try {
    changes = JSON.parse(json)
  } catch {
    return null
  }
  const ids = (value: unknown) =>
    Array.isArray(value) && value.every((id) => typeof id === 'string')
  return Array.isArray(changes?.items) &&
    changes.items.every((item) => typeof item?.itemId === 'string') &&
    ids(changes.submissions) &&
    (changes.removedItemIds === undefined || ids(changes.removedItemIds))
    ? changes
    : null
}

export function readJournalFindChanges(
  { db, prefix }: JournalSqlScope,
  request: JournalFindPageRequest,
  previous: NonNullable<JournalFindPageRequest['changes']>,
  floor: number,
  retained: number,
  headSequence: number
): JournalFindPage {
  const rescan: JournalFindPage = {
    kind: 'find-page',
    documents: [],
    nextOrdinal: null,
    floor,
    rescan: true
  }
  if (floor !== previous.floor || previous.after < retained) {
    return rescan
  }
  const ceiling = request.revision.sequence
  const events = db
    .prepare(
      'SELECT sequence, changes_json FROM journal_events WHERE session_id=? AND epoch=? AND sequence>? AND sequence<=? ORDER BY sequence LIMIT ?'
    )
    .all(...prefix, previous.after, ceiling, CHANGE_EVENTS_PER_PAGE)
  const ids = new Set<string>()
  let through = previous.after
  for (const event of events) {
    const changes =
      Number(event.sequence) === through + 1
        ? readJournalEventChanges(String(event.changes_json))
        : null
    if (!changes) {
      return rescan
    }
    for (const item of changes.items) {
      ids.add(item.itemId)
    }
    for (const id of changes.removedItemIds ?? []) {
      ids.add(id)
    }
    through++
  }
  if (events.length < CHANGE_EVENTS_PER_PAGE && through !== ceiling) {
    return rescan
  }
  return {
    kind: 'find-page',
    documents: [],
    nextOrdinal: null,
    floor,
    sequence: headSequence,
    changedIds: [...ids],
    ...(through < ceiling ? { nextChange: through } : {})
  }
}

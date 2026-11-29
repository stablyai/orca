// The session running each chat a thread status asks about now, kept across the store's lineage
// changes so a long /clear chain is walked once, not again after every unrelated clear or removal.
import {
  clearedInto,
  type AgentSessionRecordReader
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

type Reader = Pick<AgentSessionRecordReader, 'getRecord' | 'lineageRevision'>

/**
 * Resolves as `createCanonicalSessionResolver` does: the end of the chat's committed /clear chain,
 * else the chat itself when that chain can't be proved. A committed /clear pointer is written once,
 * on the session it continues out of, and a record leaves only after its successor has (see
 * agent-session-record-forget.ts), so while a chat and the end found for it both still stand, the
 * chain between them is whole: only a /clear past that end, or the end gone, needs a walk, and that
 * walk starts at the end. Results are reused unchecked until the lineage revision moves.
 */
export function createThreadStatusSessionResolver(): (store: Reader, sessionId: string) => string {
  const ends = new Map<string, { revision: object; end: string | null }>()
  return (store, sessionId) => {
    const revision = store.lineageRevision?.()
    const known = ends.get(sessionId)
    if (revision && known?.revision === revision) {
      return known.end ?? sessionId
    }
    ends.delete(sessionId)
    // A chat with no record has no chain; not kept, so a gone chat leaves nothing behind.
    if (!readRecord(store, sessionId)) {
      return sessionId
    }
    const end = (known?.end ? walkToEnd(store, known.end) : null) ?? walkToEnd(store, sessionId)
    if (revision) {
      ends.set(sessionId, { revision, end })
    }
    return end ?? sessionId
  }
}

/** The last session of the committed /clear chain from `from`; null when a record is missing or
 *  the chain loops. */
function walkToEnd(store: Reader, from: string): string | null {
  const seen = new Set<string>()
  let current = from
  for (;;) {
    if (seen.has(current)) {
      return null
    }
    seen.add(current)
    const record = readRecord(store, current)
    if (!record) {
      return null
    }
    const next = clearedInto(record)
    if (!next) {
      return current
    }
    current = next
  }
}

function readRecord(store: Reader, sessionId: string) {
  try {
    return store.getRecord(sessionId)
  } catch {
    return null
  }
}

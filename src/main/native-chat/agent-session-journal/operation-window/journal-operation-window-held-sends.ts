import type { JournalOperationWindowAnchors } from './journal-domain-operation-window'
import {
  RECENT_FAMILY_CAP,
  boundedSends,
  operationSends,
  sendHeads,
  sendsByItemId,
  type Send
} from './journal-operation-window-sends'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'

// One pass costs less than several index probes on short chats.
const MIN_INDEXED_ORDINAL = 128
const UNSETTLED = "AND (dispatch_state='pending' OR (dispatch_state='unknown' AND recovered=0))"

/** Null asks for the whole read. Look up one named turn or send only in long, settled chats. */
export function seedSends(
  scope: JournalSqlScope,
  anchors: JournalOperationWindowAnchors,
  newestOnly: boolean
): Send[] | null {
  if (anchors.throughAnchoredTurns === true) {
    return operationSends(scope, anchors)
  }
  if (newestOnly) {
    return unsettledSends(scope)
  }
  if (
    anchors.itemIds?.length ||
    anchors.latestTurns !== undefined ||
    anchors.latestEndedTurn ||
    anchors.observedSince !== undefined ||
    (anchors.turnIds?.length ?? 0) + (anchors.operationIds?.length ?? 0) !== 1
  ) {
    return null
  }
  // LIMIT prevents SQLite from walking later ordinals when the recovery check fails.
  const settled = scope.db
    .prepare(`SELECT 1 WHERE EXISTS (
    SELECT 1 FROM journal_submission_attempts INDEXED BY journal_submission_ordinal
    WHERE session_id=? AND epoch=? AND ordinal>=? LIMIT 1
  ) AND NOT EXISTS (
    SELECT 1 FROM journal_submission_attempts INDEXED BY journal_submission_recovery
    WHERE session_id=? AND epoch=? AND current=1 ${UNSETTLED}
  )`)
    .get(...scope.prefix, MIN_INDEXED_ORDINAL, ...scope.prefix)
  if (!settled) {
    return null
  }
  return anchors.operationIds?.length ? operationSends(scope, anchors, true) : []
}

/** Every send still handed over and unanswered (pending, or unknown and not recovered), wherever it
 *  sits, by the index that keeps exactly those: a recovered one is read only when the window holds it.
 *  The sends sharing a provider id or queued card with them are the caller's to add. */
function unsettledSends(scope: JournalSqlScope): Send[] | null {
  const limit = RECENT_FAMILY_CAP + 1
  const sends = sendHeads(scope, UNSETTLED, [], 'journal_submission_recovery', limit)
  return sends.length < limit ? sends : null
}

/** The unsettled `seed` with its families, or null once a send the window must hold sits before the
 *  `newest` turns: the whole read is cheaper than reading by index the stretch it pins the window to.
 *  Each family member of a held unanswered send is held, so the first older one ends the walk. */
export function recentSends(
  scope: JournalSqlScope,
  seed: Send[],
  operations: ReadonlySet<string>,
  earliest: number | null,
  newest: number,
  anchorsOnly: boolean
): Send[] | null {
  const older = (send: Send) => !anchorsOnly && reachesBefore([send], null, newest)
  if ((earliest ?? Infinity) < newest || seed.some(older)) {
    return null
  }
  const sends = boundedSends(scope, [], seed, { cap: RECENT_FAMILY_CAP, older })
  if (sends === null) {
    return null
  }
  const held = keptSends(sends, operations, newest, null, anchorsOnly)
  return reachesBefore(held, earliest, newest) ? null : sends
}

/** A late turn may name a submission directly, its provider echo, or an imported user row. */
export function distantOpeners(scope: JournalSqlScope, kept: Send[], start: number | null) {
  if (start === null || start <= 1) {
    return undefined
  }
  const missing = new Set<string>()
  for (const row of scope.db
    .prepare(`SELECT opener_item_id FROM journal_items INDEXED BY journal_items_status_turn
      WHERE session_id=? AND epoch=? AND hidden=0 AND turn_id IS NOT NULL AND root=1 AND sequence>=?`)
    .all(...scope.prefix, start)) {
    const opener = scope.examined(row).opener_item_id
    if (typeof opener === 'string') {
      missing.add(opener)
    }
  }
  const forget = (send: Send) => {
    missing.delete(send.itemId)
    if (send.providerItemId) {
      missing.delete(send.providerItemId)
    }
  }
  kept.forEach(forget)
  if (!missing.size) {
    return undefined
  }
  const sends = sendsByItemId(scope, [...missing]).filter((send) =>
    send.positions.some((at) => at < start)
  )
  sends.forEach(forget)
  const items = missing.size
    ? scope.db
        .prepare(`SELECT item_id,sequence FROM json_each(?) opener CROSS JOIN journal_items ON item_id=opener.value
      WHERE session_id=? AND epoch=? AND hidden=0 AND sequence<? AND message_role='user'`)
        .all(JSON.stringify([...missing]), ...scope.prefix, start)
        .map((row) => {
          const read = scope.examined(row)
          return {
            itemId: String(read.item_id),
            providerItemId: null,
            positions: [Number(read.sequence)]
          }
        })
    : []
  return { sends, items }
}

export function hasWindowRows(scope: JournalSqlScope, start: number, end: number): boolean {
  return !!scope.db
    .prepare(`SELECT 1 FROM journal_items INDEXED BY journal_items_visible_position
    WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>=? AND sequence<? LIMIT 1`)
    .get(...scope.prefix, start, end)
}

/** Whether a send the window must hold sits before `first` (by its rows, or the head it was sent at). */
export function reachesBefore(sends: Send[], earliest: number | null, first: number): boolean {
  return (
    (earliest ?? Infinity) < first ||
    sends.some(
      (send) =>
        (send.submittedSequence ?? Infinity) < first || send.positions.some((at) => at < first)
    )
  )
}

/** Handed over and not answered: its turn is still to be attributed. */
export function unanswered(send: Send): boolean {
  return send.dispatchState === 'pending' || (send.dispatchState === 'unknown' && !send.recovered)
}

/** The sends the window holds: anchored, unanswered or placed in it, with every send sharing a
 *  provider id or queued card with one, since attribution reads the first or last of those. */
export function keptSends(
  sends: readonly Send[],
  operations: ReadonlySet<string>,
  start: number | null,
  end: number | null,
  anchorsOnly: boolean
): Send[] {
  const after = (position: number) =>
    start !== null && position >= start && (end === null || position < end)
  const held = sends.filter(
    (send) =>
      operations.has(send.messageId) ||
      send.positions.some(after) ||
      (unanswered(send) && (!anchorsOnly || send.positions.every(after)))
  )
  if (held.length === sends.length || held.length === 0) {
    return held
  }
  const kept = new Set(held)
  // Each family (sends sharing a provider id or queued card) is walked once, from its first held member.
  const families = new Map<string, Send[]>()
  const family = (send: Send) => [
    ...(send.providerItemId === null ? [] : [`p:${send.providerItemId}`]),
    ...(send.queuedMessageId === null ? [] : [`c:${send.queuedMessageId}`])
  ]
  for (const send of sends) {
    for (const key of family(send)) {
      const members = families.get(key)
      if (members) {
        members.push(send)
      } else {
        families.set(key, [send])
      }
    }
  }
  const frontier = [...kept]
  for (let send = frontier.pop(); send; send = frontier.pop()) {
    for (const key of family(send)) {
      for (const related of families.get(key) ?? []) {
        if (!kept.has(related)) {
          kept.add(related)
          frontier.push(related)
        }
      }
      families.delete(key)
    }
  }
  return sends.filter((send) => kept.has(send))
}

// A window can read all sends or look up the sends it might hold by index.
import { journalDomainQueueRow } from '../journal-domain-queue-rows'
import type { JournalOperationWindowAnchors } from './journal-domain-operation-window'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import {
  SEND_ANSWERED_TURN_SQL,
  SEND_PLACE_ROW_SQL,
  SEND_QUEUED_CARD_SQL
} from '../database/journal-submission-window-indexes'

export type Opener = Pick<Send, 'itemId' | 'providerItemId' | 'positions'>

export type Send = {
  messageId: string
  itemId: string
  ordinal: number
  dispatchState: string
  recovered: boolean
  providerItemId: string | null
  queuedMessageId: string | null
  submittedSequence: number | null
  /** Where its opener, the provider's row for it and the turn it was answered in sit. */
  positions: number[]
  /** Its answering turn row's position, when the send names it. */
  answeredSequence: number | null
}

/** The sends an operation names: its own, every send that carried it as a queued card, and the one
 *  that consumed the card; and those an anchored row is the opener or provider row of. Each read is
 *  pinned to its index, so none visits every send. */
export function operationSends(
  scope: JournalSqlScope,
  anchors: JournalOperationWindowAnchors,
  single = false
): Send[] | null {
  const operationIds = anchors.operationIds ?? []
  const ids = operationIds.flatMap((operationId) => {
    const consumedAs = journalDomainQueueRow(scope.db, scope, operationId)?.card.consumedAs
    return consumedAs ? [operationId, consumedAs] : [operationId]
  })
  // Multiple matches can pull in a long chain of earlier turns.
  const limit = single ? 2 : undefined
  const sends = capped(limit, [
    ...itemLookups(scope, anchors.itemIds),
    () =>
      sendHeads(
        scope,
        'AND message_id IN (SELECT value FROM json_each(?))',
        [JSON.stringify(ids)],
        'journal_submission_head',
        limit
      ),
    () =>
      sendHeads(
        scope,
        `AND ${SEND_QUEUED_CARD_SQL} IN (SELECT value FROM json_each(?))`,
        [JSON.stringify(operationIds)],
        'journal_submission_queued_card',
        limit
      )
  ])
  return (
    sends &&
    boundedSends(
      scope,
      [],
      sends,
      single ? { cap: SINGLE_ANCHOR_LIMITS.family, older: () => false } : undefined
    )
  )
}

export function sendsByItemId(scope: JournalSqlScope, ids: string[]): Send[] {
  return capped(undefined, itemLookups(scope, ids)) ?? []
}

function itemLookups(scope: JournalSqlScope, ids?: readonly string[]) {
  if (!ids?.length) {
    return []
  }
  const rows = [JSON.stringify(ids)]
  return [
    () =>
      sendHeads(
        scope,
        'AND item_id IN (SELECT value FROM json_each(?))',
        rows,
        'journal_submission_item'
      ),
    () =>
      sendHeads(
        scope,
        'AND provider_item_id IN (SELECT value FROM json_each(?))',
        rows,
        'journal_submission_provider_item'
      )
  ]
}

/** The ids of the rows in `[start, end)` a send can sit on, by the index that holds only those, so a
 *  turn's tool calls are never listed. Takes the session, epoch, start and end. */
export function windowPlaceRows(column: string): string {
  return `(SELECT ${column} FROM journal_items INDEXED BY journal_items_send_place
      WHERE session_id=? AND epoch=? AND ${SEND_PLACE_ROW_SQL} AND sequence>=? AND sequence<?)`
}

/** The sends whose opener row, provider row or answering turn row, or the head they were sent at,
 *  sits in `[start, end)`. Null means the range or one lookup hit its limit. */
export function placedSends(
  scope: JournalSqlScope,
  start: number,
  end: number,
  bounds?: { sends: number; rows: number }
): Send[] | null {
  if (bounds && crowded(scope, start, end, bounds.rows)) {
    return null
  }
  const limit = bounds?.sends
  const range = [...scope.prefix, start, end]
  return capped(limit, [
    () =>
      sendHeads(
        scope,
        `AND item_id IN ${windowPlaceRows('item_id')}`,
        range,
        'journal_submission_item',
        limit
      ),
    () =>
      sendHeads(
        scope,
        `AND provider_item_id IN ${windowPlaceRows('item_id')}`,
        range,
        'journal_submission_provider_item',
        limit
      ),
    () =>
      sendHeads(
        scope,
        // `+item_id` drops the column's TEXT affinity, so the comparison keys on the indexed expression.
        `AND ${SEND_ANSWERED_TURN_SQL} IN ${windowPlaceRows('+item_id')}`,
        range,
        'journal_submission_answered_turn',
        limit
      ),
    () =>
      sendHeads(
        scope,
        'AND submitted_sequence>=? AND submitted_sequence<?',
        [start, end],
        'journal_submission_submitted',
        limit
      )
  ])
}

/** The lookups' sends once each, or null when one listed `limit` (so it may have stopped short). */
function capped(limit: number | undefined, lookups: (() => Send[])[]): Send[] | null {
  const byId = new Map<string, Send>()
  for (const lookup of lookups) {
    const sends = lookup()
    if (limit !== undefined && sends.length >= limit) {
      return null
    }
    sends.forEach((send) => byId.set(send.messageId, send))
  }
  return [...byId.values()]
}

/** Whether `[start, end)` holds more rows a send can sit on than `cap`, counted by index
 *  and stopping one past the cap. */
function crowded(scope: JournalSqlScope, start: number, end: number, cap: number): boolean {
  const counted = scope.db
    .prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM journal_items INDEXED BY journal_items_send_place
      WHERE session_id=? AND epoch=? AND ${SEND_PLACE_ROW_SQL} AND sequence>=? AND sequence<? LIMIT ?)`)
    .get(...scope.prefix, start, end, cap + 1)
  return Number(counted?.n) > cap
}

/** Most sends a newest-turns window reads by index for one walk of families; past it, the whole read. */
export const RECENT_FAMILY_CAP = 64

export const NEWEST_TURN_LIMITS = {
  rows: 1024,
  sends: RECENT_FAMILY_CAP + 1,
  family: RECENT_FAMILY_CAP
}
// A single turn or send usually lands near the head. Fall back early on older turns or shared keys.
export const SINGLE_ANCHOR_LIMITS = { rows: 64, sends: 8, family: 0 }

/** A walk of families that settles on the whole read: past `cap` sends, or at one `older` send. */
export type FamilyBound = { cap: number; older: (send: Send) => boolean }

/** `sends` with `more`, once each by message id, and every send sharing a provider id or queued card
 *  with one of them (attribution reads the first or last of those), each found by index. */
export function withSends(
  scope: JournalSqlScope,
  sends: readonly Send[],
  more: readonly Send[]
): Send[] {
  return boundedSends(scope, sends, more) ?? [...sends]
}

/** As `withSends`, or null as soon as `bound` settles on the whole read: at an `older` send, or once
 *  the walk adds more than `cap` sends past `sends` and `more`. Each lookup lists a bounded number of
 *  sends, so the walk's work is bounded however large a family grows. */
export function boundedSends(
  scope: JournalSqlScope,
  sends: readonly Send[],
  more: readonly Send[],
  bound?: FamilyBound
): Send[] | null {
  const byId = new Map(sends.map((send) => [send.messageId, send]))
  let added = [...new Map(more.map((send) => [send.messageId, send])).values()].filter(
    (send) => !byId.has(send.messageId)
  )
  const most = bound ? byId.size + added.length + bound.cap : Infinity
  while (added.length > 0) {
    added.forEach((send) => byId.set(send.messageId, send))
    if (bound && (byId.size > most || added.some(bound.older))) {
      return null
    }
    const limit = bound ? most + 1 : undefined
    const providers = [...new Set(added.flatMap((send) => send.providerItemId ?? []))]
    const cards = [...new Set(added.flatMap((send) => send.queuedMessageId ?? []))]
    const related = capped(limit, [
      () =>
        providers.length > 0
          ? sendHeads(
              scope,
              'AND provider_item_id IN (SELECT value FROM json_each(?))',
              [JSON.stringify(providers)],
              'journal_submission_provider_item',
              limit
            )
          : [],
      () =>
        cards.length > 0
          ? sendHeads(
              scope,
              `AND ${SEND_QUEUED_CARD_SQL} IN (SELECT value FROM json_each(?))`,
              [JSON.stringify(cards)],
              'journal_submission_queued_card',
              limit
            )
          : []
    ])
    // Every send a lookup lists is in a walked family, so a full lookup means the walk is past the cap.
    if (related === null) {
      return null
    }
    const seen = new Set<string>()
    added = related.filter((send) => {
      const fresh = !byId.has(send.messageId) && !seen.has(send.messageId)
      seen.add(send.messageId)
      return fresh
    })
  }
  return [...byId.values()].toSorted((a, b) => a.ordinal - b.ordinal)
}

/** Every current send's selectors (or those `where` picks) and where its rows sit; payloads are
 *  decoded only for those kept. */
export function sendHeads(
  scope: JournalSqlScope,
  where = '',
  params: readonly (string | number)[] = [],
  index?: string,
  /** At most this many, in index order rather than by ordinal, so the lookup stops early. */
  limit?: number
): Send[] {
  const at = (column: string) => `(SELECT sequence FROM journal_items item
    WHERE item.session_id=send.session_id AND item.epoch=send.epoch AND item.item_id=${column}
    AND item.hidden=0)`
  // Bind the session and epoch as values so SQLite can reuse this plan across chats.
  return scope.db
    .prepare(`SELECT message_id,item_id,ordinal,dispatch_state,recovered,provider_item_id,submitted_sequence,
    (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.queuedMessageId') END) AS queued_message_id,
    ${at('send.item_id')} AS opener_sequence,${at('send.provider_item_id')} AS provider_sequence,
    ${at("(CASE WHEN json_valid(send.payload_json) THEN json_extract(send.payload_json,'$.answeredInTurn.turnItemId') END)")} AS answered_sequence
    FROM journal_submission_attempts send ${index ? `INDEXED BY ${index}` : ''} WHERE session_id=+? AND epoch=+? AND current=1 ${where}
    ${limit === undefined ? 'ORDER BY ordinal' : `LIMIT ${limit}`}`)
    .all(...scope.prefix, ...params)
    .map((row) => {
      const read = scope.examined(row)
      return {
        messageId: String(read.message_id),
        itemId: String(read.item_id),
        ordinal: Number(read.ordinal),
        dispatchState: String(read.dispatch_state),
        recovered: Number(read.recovered) === 1,
        providerItemId: read.provider_item_id === null ? null : String(read.provider_item_id),
        queuedMessageId: read.queued_message_id === null ? null : String(read.queued_message_id),
        submittedSequence:
          read.submitted_sequence === null ? null : Number(read.submitted_sequence),
        answeredSequence:
          read.answered_sequence === null || read.answered_sequence === undefined
            ? null
            : Number(read.answered_sequence),
        positions: [read.opener_sequence, read.provider_sequence, read.answered_sequence].flatMap(
          (value) => (value === null || value === undefined ? [] : [Number(value)])
        )
      }
    })
}

/** Anchored by its newest turns and nothing else, so only sends placed in it or unsettled count. */
export function newestTurnsOnly(anchors: JournalOperationWindowAnchors): boolean {
  return (
    anchors.latestTurns !== undefined &&
    !anchors.operationIds?.length &&
    !anchors.itemIds?.length &&
    !anchors.turnIds?.length &&
    !anchors.latestEndedTurn &&
    anchors.afterSequence === undefined &&
    anchors.observedSince === undefined
  )
}

/** Thrown by an `indexedOnly` read that would otherwise take every send in the conversation. */
export class JournalWindowNotIndexed extends Error {
  constructor() {
    super('journal window needs the whole conversation')
    this.name = 'JournalWindowNotIndexed'
  }
}

/** Every current send. An `indexedOnly` read must stop here. */
export function wholeSends(scope: JournalSqlScope, anchors: JournalOperationWindowAnchors): Send[] {
  if (anchors.indexedOnly) {
    throw new JournalWindowNotIndexed()
  }
  return sendHeads(scope)
}

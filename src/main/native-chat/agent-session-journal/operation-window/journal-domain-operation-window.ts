import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { journalDomainQueueRow } from '../journal-domain-queue-rows'
import type { QueuedMessageRow } from '../queued-messages/queued-message-table'
import { readJournalConversationToken } from '../context-epochs/journal-context-epoch'
import { journalDomainContextHead } from '../continuation/journal-sql-continuation-context'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import { readOperationWindowItems, readWindowSubmissions } from './journal-operation-window-rows'
import { marginBefore, unnamedPromptBefore } from './journal-operation-window-turn-ahead'
import { marginAfter, windowEnd } from './journal-operation-window-end'
import {
  type Send,
  type Opener,
  newestTurnsOnly,
  NEWEST_TURN_LIMITS,
  SINGLE_ANCHOR_LIMITS,
  boundedSends,
  placedSends,
  wholeSends,
  withSends
} from './journal-operation-window-sends'
import {
  distantOpeners,
  hasWindowRows,
  keptSends,
  seedSends,
  reachesBefore,
  recentSends,
  unanswered
} from './journal-operation-window-held-sends'

/** Where a reader's interest starts; the window runs from a turn ahead of the earliest to the head. */
export type JournalOperationWindowAnchors = {
  caller?:
    | 'automation-watch'
    | 'bot-acting-turn-read'
    | 'bot-chat-reads'
    | 'bot-group-follow-up-delivery'
    | 'bot-group-latest'
    | 'bot-group-lost-ends'
    | 'bot-group-turn-operation'
    | 'bot-turn-origin'
    | 'bots-kickoff'
    | 'connector-leave-thread'
    | 'ended-turn'
    | 'new-work-sender-mailbox'
    | 'reply-evidence'
    | 'report-claim'
    | 'send-wait'
    | 'turn-context'
  /** Sends, by client message id or by the queued card id they carried. */
  operationIds?: readonly string[]
  /** Rows by item id. */
  itemIds?: readonly string[]
  /** Turn rows by the provider's turn id. */
  turnIds?: readonly string[]
  /** The turn row whose end is newest, the last of any tie. */
  latestEndedTurn?: boolean
  /** The newest this many root turns; fewer than that is the whole conversation. */
  latestTurns?: number
  /** Every row after this sequence. */
  afterSequence?: number
  /** Every row observed at or after this time, with the turns that hold them. */
  observedSince?: number
  /** A send still unanswered from before the anchors (one Orca died handing over) neither widens
   *  the window nor comes along; later ones, and ones with no rows yet, still do. */
  anchorsOnly?: boolean
  /** Readers that walk backwards across turns need an unbroken history to the oldest unanswered send. */
  includeUnansweredHistory?: boolean
  /** With `latestTurns` alone: a read that would take the whole conversation's sends throws
   *  `JournalWindowNotIndexed` instead, for a reader whose answer is optional and must stay cheap. */
  indexedOnly?: boolean
  /** No turn ahead of the anchors: for readers that weigh only the anchored turns' own rows. */
  withoutTurnAhead?: boolean
  /** Tool calls come without their output text (its size and digest stay), which SQLite drops
   *  before the reader decodes a row: for readers that weigh who spoke and what ran, never what a
   *  tool printed, which is nearly all of a long chat's bytes. */
  withoutToolOutput?: boolean
  /** With `operationIds` or `itemIds` alone, for a reader of those anchors' own turns: the window
   *  ends where the next root turn opens, and only the anchored sends and those placed in it are read,
   *  so its cost never grows with the chat after them. Unanswered sends outside it do not come along. */
  throughAnchoredTurns?: boolean
  /** Only the rows that say who opened and ran each turn: messages, turn and status rows, and any
   *  row of no known turn (it ends a turn's reach); never tool calls or diffs. */
  turnShape?: boolean
  /** No reasoning messages, except any of no known turn (it ends a turn's reach). */
  withoutReasoning?: boolean
  /** No submission rows or send-reach widening: for readers that inspect only the anchored items
   *  and discard `snapshot.submissions`. */
  withoutSends?: boolean
  /** For send verdicts: root turn records and the held sends' own submission rows. */
  sendTurnEvidence?: boolean
}

export type JournalOperationWindow = {
  snapshot: AgentJournalSnapshot
  /** The window starts at the conversation's first row, so it holds everything. */
  complete: boolean
  /** Current opaque conversation token on the same read snapshot (populated for send-wait reads). */
  conversationToken?: string
  /** The single anchored queue row on the same read snapshot (populated for send-wait reads). */
  card?: QueuedMessageRow | null
}

/**
 * The visible rows from a margin ahead of the anchors through the head, and the sends that touch
 * them: every turn the window holds has the root turn before it and that turn's prompt, and every
 * send that names, opened, steered into or shares a provider id or card with a held turn is present,
 * so per-turn readings (attribution, sole input, answers) over it equal those over the conversation.
 * Older unanswered sends bring their own evidence without the intervening history.
 */
export function readJournalDomainOperationWindow(
  scope: JournalSqlScope,
  anchors: JournalOperationWindowAnchors
): JournalOperationWindow {
  // A window through its anchored turns reads only the sends it can hold, each found by index, so
  // opening one old turn costs the same however many sends the chat has made since.
  const bounded = anchors.throughAnchoredTurns === true
  if (
    bounded &&
    (anchors.turnIds?.length ||
      anchors.latestEndedTurn ||
      anchors.latestTurns !== undefined ||
      anchors.afterSequence !== undefined ||
      anchors.observedSince !== undefined)
  ) {
    throw new Error('a window through its anchored turns is anchored by operation or item ids')
  }
  // A window of the newest turns alone reads the sends placed in it and the unsettled ones, each by
  // index, so reading whom the newest turn acts for costs the same however long the chat ran before.
  const newestOnly = !bounded && newestTurnsOnly(anchors)
  if (anchors.indexedOnly && !newestOnly) {
    throw new Error('an indexed-only window is anchored by its newest turns alone')
  }
  const withoutSends = anchors.withoutSends === true
  if (withoutSends && (anchors.operationIds?.length || bounded || anchors.sendTurnEvidence)) {
    throw new Error('withoutSends cannot be combined with send-anchored windows')
  }
  const seeded = withoutSends ? [] : seedSends(scope, anchors, newestOnly)
  let indexed = seeded !== null
  let sends = seeded ?? wholeSends(scope, anchors)
  const operations = withoutSends ? new Set<string>() : resolveOperations(scope, sends, anchors)
  // Where each anchored send's own turn may reach: past the first turn after it when it names its
  // turn (a turn row naming it, or its answeredInTurn), past the second when it doesn't (an older
  // import, placed by position, whose own turn may be that first one).
  const reaches: { last: number; placed: boolean }[] = []
  const anchorAt = anchorPositions(scope, anchors, bounded ? reaches : undefined)
  const separate = separatesEarlierSends(anchors)
  const anchored = [
    ...sends.flatMap((send) => {
      if (operations.has(send.messageId)) {
        const turns = openedTurnPositions(scope, send)
        const at = [...send.positions, ...turns]
        if (at.length > 0) {
          reaches.push({
            last: Math.max(...at),
            placed: turns.length > 0 || send.answeredSequence !== null
          })
        }
        // Nothing of it is saved where a reading can place it: only the whole conversation answers.
        return at.length > 0 ? at : send.submittedSequence !== null ? [send.submittedSequence] : [0]
      }
      return !separate && unanswered(send) && !anchors.anchorsOnly ? send.positions : []
    }),
    ...anchorAt
  ]
  const earliest = anchored.length > 0 ? Math.min(...anchored) : null
  if (newestOnly && indexed && !withoutSends) {
    const newest = Math.min(...anchorAt)
    const recent = recentSends(scope, sends, operations, earliest, newest, !!anchors.anchorsOnly)
    indexed = recent !== null
    sends = recent ?? wholeSends(scope, anchors)
  }
  let start =
    earliest === null
      ? null
      : anchors.withoutTurnAhead
        ? earliest
        : marginBefore(scope, earliest, anchors.indexedOnly)
  const end = earliest !== null && bounded ? windowEnd(scope, reaches) : null
  const limits = bounded ? undefined : newestOnly ? NEWEST_TURN_LIMITS : SINGLE_ANCHOR_LIMITS
  let previousStart: number | null = null
  let kept: Send[] = []
  let earlierSends: Set<Opener> | undefined
  // A held send's own rows, and the head it was sent at, are held too: a turn may claim a send by
  // that position. No margin here, so the window never walks back a turn per held send.
  for (; !withoutSends;) {
    if (indexed && start !== null) {
      const until = previousStart ?? end ?? Number.MAX_SAFE_INTEGER
      const placed = placedSends(scope, start, until, limits)
      const older = (send: Send) => newestOnly && reachesBefore([send], null, start ?? Infinity)
      const walked = !limits
        ? withSends(scope, sends, placed ?? [])
        : placed && boundedSends(scope, sends, placed, { cap: limits.family, older })
      indexed = walked !== null
      sends = walked ?? wholeSends(scope, anchors)
    }
    kept = keptSends(sends, operations, start, end, anchors.anchorsOnly === true)
    earlierSends =
      separate && kept.some(unanswered)
        ? new Set(keptSends(kept, new Set(), null, null, false))
        : undefined
    const reach = kept.flatMap((send) =>
      earlierSends?.has(send) && !operations.has(send.messageId)
        ? []
        : [...send.positions, ...(send.submittedSequence !== null ? [send.submittedSequence] : [])]
    )
    const next = reach.length > 0 ? Math.min(start ?? Infinity, ...reach) : start
    if (next === null || (start !== null && next >= start)) {
      break
    }
    if (indexed && !bounded) {
      // A handover can move a prompt past its submission. Check that gap once for other sends.
      if (newestOnly || previousStart !== null) {
        indexed = false
        sends = wholeSends(scope, anchors)
      } else if (start !== null && !hasWindowRows(scope, next, start)) {
        start = next
        break
      }
    }
    previousStart = start
    start = next
  }
  const late = separate ? distantOpeners(scope, kept, start) : undefined
  if (late) {
    kept = [...kept, ...late.sends].toSorted((a, b) => a.ordinal - b.ordinal)
    earlierSends = new Set([...(earlierSends ?? []), ...late.sends, ...late.items])
  }
  const items = readHeldItems(scope, anchors, start, end, kept, earlierSends)
  const first = scope.db
    .prepare(`SELECT MIN(sequence) AS sequence FROM journal_items INDEXED BY journal_items_visible_position
    WHERE session_id=? AND epoch=? AND hidden=0`)
    .get(...scope.prefix)?.sequence
  const cursor = journalDomainContextHead(scope.db, scope)
  // Journal sequences can hold multiple items. Measure the range without rescanning filtered rows.
  scope.work.windowSequences =
    start === null ? 0 : Math.max(0, (end ?? cursor.sequence + 1) - Math.max(1, start))
  return {
    snapshot: {
      sessionId: scope.sessionId,
      cursor,
      items,
      submissions: readWindowSubmissions(scope, kept)
    },
    complete:
      end === null &&
      (first === null || first === undefined || (start !== null && start <= Number(first))),
    ...(anchors.sendTurnEvidence
      ? {
          conversationToken: readJournalConversationToken(scope.db, scope),
          ...(anchors.operationIds?.length === 1
            ? {
                card: journalDomainQueueRow(scope.db, scope, anchors.operationIds[0])?.card ?? null
              }
            : {})
        }
      : {})
  }
}

function separatesEarlierSends(anchors: JournalOperationWindowAnchors): boolean {
  return (
    !anchors.throughAnchoredTurns &&
    !anchors.anchorsOnly &&
    !anchors.includeUnansweredHistory &&
    !anchors.withoutSends
  )
}

function readHeldItems(
  scope: JournalSqlScope,
  anchors: JournalOperationWindowAnchors,
  start: number | null,
  end: number | null,
  kept: Send[],
  earlierSends: Set<Opener> | undefined
): AgentJournalRenderItem[] {
  const earlier = earlierSends && earlierEvidence(scope, earlierSends, start ?? Infinity)
  if (start === null && !earlier) {
    return []
  }
  return readOperationWindowItems(
    scope,
    start ?? Number.MAX_SAFE_INTEGER,
    anchors,
    end,
    anchors.sendTurnEvidence
      ? kept.map((send) => agentJournalSubmissionKey(send.messageId))
      : undefined,
    earlier
  )
}

/** Keep distant prompts with turns that name them. Without an echo, only the next root turn
 * can claim a prompt by position. The gap must never make that turn look like a recent one. */
function earlierEvidence(scope: JournalSqlScope, family: Set<Opener>, start: number) {
  const items = new Set<string>()
  const positions = new Set<number>()
  for (const send of family) {
    for (const at of send.positions) {
      if (at >= start) {
        continue
      }
      items.add(send.itemId)
      if (send.providerItemId) {
        items.add(send.providerItemId)
      }
      positions.add(at)
      const next = marginAfter(scope, at)
      if (next !== null && next < start) {
        positions.add(next)
      }
    }
    for (const at of openedTurnPositions(scope, send)) {
      if (at < start) {
        positions.add(at)
      }
    }
  }
  return positions.size ? { positions: [...positions], items: [...items] } : undefined
}

/** Each operation's sends (its own id, every send that carried it as a queued card, and the card's
 *  latest consumption), and the sends an anchored row is the opener or provider row of. */
function resolveOperations(
  scope: JournalSqlScope,
  sends: readonly Send[],
  anchors: JournalOperationWindowAnchors
): Set<string> {
  const rows = new Set(anchors.itemIds)
  const ids = new Set(
    sends.flatMap((send) =>
      rows.has(send.itemId) || (send.providerItemId !== null && rows.has(send.providerItemId))
        ? [send.messageId]
        : []
    )
  )
  for (const operationId of anchors.operationIds ?? []) {
    const consumedAs = journalDomainQueueRow(scope.db, scope, operationId)?.card.consumedAs
    for (const send of sends) {
      if (
        send.messageId === operationId ||
        send.queuedMessageId === operationId ||
        send.messageId === consumedAs
      ) {
        ids.add(send.messageId)
      }
    }
  }
  return ids
}

/** Root turn rows that name the send's opener or provider id as theirs. */
function openedTurnPositions(scope: JournalSqlScope, send: Opener): number[] {
  return [send.itemId, ...(send.providerItemId ? [send.providerItemId] : [])]
    .flatMap((key) =>
      scope.db
        .prepare(`SELECT sequence FROM journal_items INDEXED BY journal_items_opener
        WHERE session_id=? AND epoch=? AND hidden=0 AND opener_item_id=? AND root=1 AND turn_id IS NOT NULL`)
        .all(...scope.prefix, key)
    )
    .map((row) => Number(scope.examined(row).sequence))
}

/** Where the anchors sit; `reaches` takes each row's turn: placed if a root turn, else a prompt's. */
function anchorPositions(
  scope: JournalSqlScope,
  anchors: JournalOperationWindowAnchors,
  reaches?: { last: number; placed: boolean }[]
): number[] {
  const rows: SqliteRow[] = []
  // An id a provider echo named reads as the row the journal keeps it under (a Claude opener).
  const item = scope.db.prepare(`SELECT sequence,opener_item_id,root AND turn_id NOT NULL AS turn
    FROM journal_items WHERE session_id=? AND epoch=? AND hidden=0 AND item_id=COALESCE(
      (SELECT item_id FROM journal_item_aliases WHERE session_id=? AND epoch=? AND provider_item_id=?),?)`)
  const itemAt = (itemId: string) => item.get(...scope.prefix, ...scope.prefix, itemId, itemId)
  for (const itemId of anchors.itemIds ?? []) {
    const row = itemAt(itemId)
    rows.push(...(row ? [row] : []))
    reaches?.push(...(row ? [{ last: Number(row.sequence), placed: Number(row.turn) === 1 }] : []))
  }
  for (const turnId of anchors.turnIds ?? []) {
    rows.push(
      ...scope.db
        .prepare(`SELECT sequence,opener_item_id FROM journal_items INDEXED BY journal_items_named_turn
        WHERE session_id=? AND epoch=? AND hidden=0 AND turn_id=?`)
        .all(...scope.prefix, turnId)
    )
  }
  if (anchors.latestEndedTurn) {
    const row = scope.db
      .prepare(`SELECT sequence,opener_item_id FROM journal_items INDEXED BY journal_items_kind
      WHERE session_id=? AND epoch=? AND hidden=0 AND kind='turn' AND lifecycle_state IS NOT 'running'
      ORDER BY COALESCE(turn_completed_at,0) DESC,sequence DESC,sequence_index DESC,ordinal DESC LIMIT 1`)
      .get(...scope.prefix)
    rows.push(...(row ? [row] : []))
  }
  const positions = rows.flatMap((row) => {
    scope.examined(row)
    // A turn's prompt sits ahead of it, sometimes ahead of the turn before.
    const opener =
      typeof row.opener_item_id === 'string' ? itemAt(row.opener_item_id)?.sequence : undefined
    return [Number(row.sequence), ...(opener === undefined ? [] : [Number(opener)])]
  })
  if (anchors.latestTurns !== undefined) {
    const turns = scope.db
      .prepare(`SELECT sequence,COALESCE(opener_item_id,item_id)=item_id AS unnamed
      FROM journal_items INDEXED BY journal_items_status_turn
      WHERE session_id=? AND epoch=? AND hidden=0 AND turn_id IS NOT NULL AND root=1
      ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT ?`)
      .all(...scope.prefix, anchors.latestTurns)
    const first = turns.length < anchors.latestTurns ? 0 : Number(turns.at(-1)!.sequence)
    const ahead = anchors.withoutTurnAhead && !anchors.indexedOnly
    const unnamed = first > 0 && ahead && turns.at(-1)!.unnamed === 1
    positions.push(first, ...(unnamed ? unnamedPromptBefore(scope, first) : []))
  }
  if (anchors.afterSequence !== undefined) {
    positions.push(anchors.afterSequence + 1)
  }
  if (anchors.observedSince !== undefined) {
    positions.push(observedSincePosition(scope, anchors.observedSince))
  }
  return positions
}

/** Root turns newest first until one began before the time: rows from it on hold every later one. */
function observedSincePosition(scope: JournalSqlScope, since: number): number {
  let before: [number, number, number] = [Number.MAX_SAFE_INTEGER, 0, 0]
  for (;;) {
    const rows = scope.db
      .prepare(`SELECT sequence,sequence_index,ordinal,payload_json FROM journal_items
      INDEXED BY journal_items_status_turn WHERE session_id=? AND epoch=? AND hidden=0
      AND turn_id IS NOT NULL AND root=1 AND (sequence,sequence_index,ordinal)<(?,?,?)
      ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT 64`)
      .all(...scope.prefix, ...before)
    for (const row of rows) {
      const turn = scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
      if (turn.observedAt < since) {
        return turn.sequence
      }
    }
    if (rows.length < 64) {
      return 0
    }
    const last = rows.at(-1)!
    before = [Number(last.sequence), Number(last.sequence_index), Number(last.ordinal)]
  }
}

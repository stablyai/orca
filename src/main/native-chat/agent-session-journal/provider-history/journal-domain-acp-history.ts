import { decodePersistedAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { isReadableAgentSessionStoreRecord } from '../../../runtime/agent-session/records/agent-session-store-row-rules'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { providerTimelineKeyPart } from '../../agent-session-timeline/provider-timeline-identity'
import {
  acpHistoryHasOutput,
  acpPromptWords,
  type AcpNativeTurn,
  type AcpPromptWords
} from '../../../acp/history/acp-history-turn-content'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { journalCanonicalItemId, journalVisibleItem } from '../history/journal-sql-item-reads'
import { ITEMS_BY_KIND_PAGE_JSON_BUDGET } from '../items/journal-items-by-kind-page'
import { boundedStoredJson, boundedStoredJsonSql } from '../output/journal-stored-json-bounds'
import { measureJournalStoredRow } from '../items/journal-stored-output-rows'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'

export type JournalAcpHistoryRead = {
  kind: 'acp-history'
  agent: string
  sessionId: string
  providerSessionId: string
  after: JournalAcpTurnCursor | null
}

/** A position in the named-turn index, so each page seeks rather than rescans. */
export type JournalAcpTurnCursor = [
  turnId: string,
  sequence: number,
  sequenceIndex: number,
  ordinal: number
]

/** One page of turn facts, in index order; callers order natives by sequence, then admission. */
export type JournalAcpHistory = {
  /** The chat's own lifecycle rows in the provider session's turn namespace. */
  turns: { itemId: string; userItemId: string | null }[]
  copiedVibeTurns?: string[]
  natives: (AcpNativeTurn & { ordinal: number })[]
  /** What was sent while a turn ran (populated on the first page). */
  followups: { turnItemId: string; words: AcpPromptWords }[]
  /** The latest visible turn or context-clear marker in the epoch (populated on the first page). */
  latestTurnItemId: string | null
  /** Whether any provider-adopted row lacks proof from the journal fork boundary. */
  adopted: boolean
  next: JournalAcpTurnCursor | null
}

export type JournalAcpHistoryRowsRead = { kind: 'acp-history-rows'; itemIds: readonly string[] }

/** Visible rows among the named keys: position and placement only. */
export type JournalAcpHistoryRow = { itemId: string; sequence: number; turnItemId: string | null }

export type JournalAcpHistoryItemsRead = { kind: 'acp-history-items'; itemIds: readonly string[] }

export type JournalAcpHistoryItems = {
  items: AgentJournalRenderItem[]
  canonical: [itemId: string, canonicalItemId: string][]
  /** How many leading `itemIds` this page answered. */
  consumed: number
}

/** The kinds ACP catch-up reads; every kind but Orca cards. */
const KINDS = `('message','tool-call','diff','approval','question','status','turn')`

/** Turns scanned per page; each answers a few short strings. */
const TURNS_PAGE = 1_024

/**
 * One page of turn rows in index order after the cursor: the rest of the cursor's turn, then the
 * turns after it, so each part's index seek starts at the cursor rather than before it.
 */
function* turnPage(
  { db, prefix }: JournalSqlScope,
  namespace: string,
  after: JournalAcpTurnCursor | null | undefined,
  forkEnd: number[] | undefined
) {
  const inherited = forkEnd ? '(sequence,sequence_index,ordinal)<=(?,?,?)' : '0'
  const select = `SELECT item_id,sequence,sequence_index,turn_id,opener_item_id,ordinal,${inherited} AS inherited FROM journal_items
    INDEXED BY journal_items_named_turn WHERE session_id=? AND epoch=? AND hidden=0 AND turn_id IS NOT NULL`
  let left = TURNS_PAGE
  if (after) {
    for (const row of db
      .prepare(`${select} AND turn_id=? AND (sequence,sequence_index,ordinal)>(?,?,?)
        ORDER BY sequence,sequence_index,ordinal LIMIT ?`)
      .iterate(...(forkEnd ?? []), ...prefix, ...after, left)) {
      left--
      yield row
    }
  }
  if (left > 0) {
    yield* db
      .prepare(`${select} AND turn_id${after ? '>' : '>='}? AND turn_id<?
        ORDER BY turn_id,sequence,sequence_index,ordinal LIMIT ?`)
      .iterate(
        ...(forkEnd ?? []),
        ...prefix,
        after?.[0] ?? namespace,
        `${namespace.slice(0, -1)};`,
        left
      )
  }
}

function vibeForkBoundary(scope: JournalSqlScope, nativeId: string) {
  const raw = scope.db
    .prepare('SELECT record_json FROM agent_session_records WHERE session_id=?')
    .get(scope.sessionId)
  const stored = raw && scope.parse(String(scope.examined(raw).record_json))
  if (!isReadableAgentSessionStoreRecord(scope.sessionId, stored)) {
    return undefined
  }
  const record = decodePersistedAgentSessionRecord(stored).record
  const fork = record.forkedFrom
  const current = record.providerHandleChain.at(-1)?.handle
  if (
    record.provider !== 'mistral-vibe' ||
    current?.nativeId !== nativeId ||
    !fork ||
    fork.portable ||
    fork.childBoundary?.kind !== 'item' ||
    typeof fork.childBoundary.itemId !== 'string'
  ) {
    return undefined
  }
  const anchor = parseAgentJournalItemKey(fork.childBoundary.itemId)
  if (
    anchor?.provider !== 'legacy' ||
    anchor.agent !== 'mistral-vibe' ||
    anchor.sessionId !== nativeId
  ) {
    return undefined
  }
  const row = scope.db
    .prepare(
      'SELECT sequence,sequence_index,ordinal FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0'
    )
    .get(...scope.prefix, fork.childBoundary.itemId)
  return row ? [Number(row.sequence), Number(row.sequence_index), Number(row.ordinal)] : undefined
}

function sentWords({ db, prefix }: JournalSqlScope, itemId: string): AcpPromptWords | null {
  const body = journalVisibleItem(db, prefix, itemId)?.body
  return body?.kind === 'message' && !body.command ? acpPromptWords(body.blocks) : null
}

/** What Orca sent into a turn that already ran; the prompt that opened it isn't one. */
function readFollowups(scope: JournalSqlScope): JournalAcpHistory['followups'] {
  return scope.db
    .prepare(`SELECT sent.item_id,sent.turn_item_id
      FROM journal_items sent INDEXED BY journal_items_user_message
      JOIN journal_items turn ON turn.session_id=sent.session_id AND turn.epoch=sent.epoch
        AND turn.item_id=sent.turn_item_id AND turn.opener_item_id IS NOT sent.item_id
      WHERE sent.session_id=? AND sent.epoch=? AND sent.hidden=0 AND sent.kind='message'
        AND sent.message_role='user' AND sent.item_id>='orca:' AND sent.item_id<'orca;'
      ORDER BY sent.ordinal`)
    .all(...scope.prefix)
    .flatMap((row) => {
      const words = sentWords(scope, String(row.item_id))
      return words ? [{ turnItemId: String(row.turn_item_id), words }] : []
    })
}

/** Turn facts only; no saved output leaves the reader. */
export function readJournalDomainAcpHistory(
  scope: JournalSqlScope,
  read: JournalAcpHistoryRead
): JournalAcpHistory {
  const { db, prefix } = scope
  const namespace = `p:${providerTimelineKeyPart(read.providerSessionId)}:`
  const turns: JournalAcpHistory['turns'] = []
  const natives: JournalAcpHistory['natives'] = []
  const boundary =
    read.agent === 'mistral-vibe' ? vibeForkBoundary(scope, read.providerSessionId) : undefined
  const copiedVibeTurns: string[] = []
  let scanned = 0
  let last: JournalAcpTurnCursor | null = null
  // Leaves out status rows: Orca's own notes on a turn (stopped, failed, cut off) are no answer.
  const scoped =
    db.prepare(`SELECT item_id,kind FROM journal_items INDEXED BY journal_items_stop_turn
    WHERE session_id=? AND epoch=? AND hidden=0 AND turn_item_id=?
    AND kind IN ('message','tool-call','diff','approval','question')`)
  for (const row of turnPage(scope, namespace, read.after, boundary)) {
    scanned++
    last = [
      String(row.turn_id),
      Number(row.sequence),
      Number(row.sequence_index),
      Number(row.ordinal)
    ]
    const itemId = String(row.item_id)
    const identity = parseAgentJournalItemKey(itemId)
    if (
      row.inherited &&
      identity?.provider === 'legacy' &&
      identity.agent === read.agent &&
      identity.sessionId === read.providerSessionId
    ) {
      copiedVibeTurns.push(String(row.turn_id))
    }
    if (
      identity?.provider !== 'legacy' ||
      identity.agent !== read.agent ||
      identity.sessionId !== read.sessionId
    ) {
      continue
    }
    const userItemId = row.opener_item_id ? String(row.opener_item_id) : null
    turns.push({ itemId, userItemId })
    if (
      !userItemId ||
      parseAgentJournalItemKey(userItemId)?.provider !== 'orca' ||
      identity.recordId !== `turn-lifecycle:${String(row.turn_id)}`
    ) {
      continue
    }
    let output = false
    for (const item of scoped.iterate(...prefix, itemId)) {
      output =
        item.kind !== 'message' ||
        acpHistoryHasOutput(journalVisibleItem(db, prefix, String(item.item_id))!.body)
      if (output) {
        break
      }
    }
    natives.push({
      itemId,
      sequence: Number(row.sequence),
      ordinal: Number(row.ordinal),
      output,
      words: sentWords(scope, userItemId)
    })
  }
  const adoptedPrefix = agentJournalItemKey({
    provider: 'legacy',
    agent: read.agent,
    sessionId: read.providerSessionId,
    recordId: ''
  })
  let adopted = false
  if (!read.after) {
    for (const row of db
      .prepare(`SELECT item_id FROM journal_items
    WHERE session_id=? AND epoch=? AND item_id>=? AND item_id<? AND hidden=0 AND kind IN ${KINDS}
      ${boundary ? 'AND (sequence,sequence_index,ordinal)>(?,?,?)' : ''}`)
      .iterate(...prefix, adoptedPrefix, `${adoptedPrefix.slice(0, -1)};`, ...(boundary ?? []))) {
      const identity = parseAgentJournalItemKey(String(row.item_id))
      if (
        identity?.provider === 'legacy' &&
        identity.agent === read.agent &&
        identity.sessionId === read.providerSessionId
      ) {
        adopted = true
        break
      }
    }
  }
  const latestTurn = read.after
    ? null
    : db
        .prepare(
          `SELECT item_id FROM journal_items INDEXED BY journal_items_turn_marker
           WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1
           ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1`
        )
        .get(...prefix)
  return {
    turns,
    natives,
    followups: read.after ? [] : readFollowups(scope),
    latestTurnItemId: latestTurn ? String(latestTurn.item_id) : null,
    adopted,
    ...(copiedVibeTurns.length ? { copiedVibeTurns } : {}),
    next: scanned === TURNS_PAGE ? last : null
  }
}

/** Callers bound `itemIds`, so the reply scales with the replay, never the chat. */
export function readJournalDomainAcpHistoryRows(
  scope: JournalSqlScope,
  itemIds: readonly string[]
): JournalAcpHistoryRow[] {
  const { db, prefix } = scope
  const placement = db.prepare(`SELECT sequence,turn_item_id FROM journal_items
    WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0 AND kind IN ${KINDS}`)
  return itemIds.flatMap((itemId) => {
    const row = placement.get(...prefix, itemId)
    return row
      ? [
          {
            itemId,
            sequence: Number(row.sequence),
            turnItemId: row.turn_item_id ? String(row.turn_item_id) : null
          }
        ]
      : []
  })
}

/** Saved rows by key, paged and shortened as an item visit reads them; a lone larger row still goes. */
export function readJournalDomainAcpHistoryItems(
  scope: JournalSqlScope,
  itemIds: readonly string[]
): JournalAcpHistoryItems {
  const { db, prefix } = scope
  const canonicalOf = journalCanonicalItemId(db, prefix)
  const payload =
    db.prepare(`SELECT ${boundedStoredJsonSql('payload_json', 'payload_json', { shortenColumn: 'payload_json' })},
    output_blob, item_owner_json FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0`)
  const items: AgentJournalRenderItem[] = []
  const canonical: JournalAcpHistoryItems['canonical'] = []
  let used = 0
  for (const itemId of itemIds) {
    const row = payload.get(...prefix, itemId)
    if (row) {
      const { bytes, item } = measureJournalStoredRow(db, prefix, {
        payload_json: boundedStoredJson(row, 'payload_json'),
        output_blob: row.output_blob,
        item_owner_json: row.item_owner_json
      })
      if (items.length > 0 && used + bytes > ITEMS_BY_KIND_PAGE_JSON_BUDGET) {
        break
      }
      used += bytes
      items.push(item())
    }
    canonical.push([itemId, canonicalOf(itemId)])
  }
  return { items, canonical, consumed: canonical.length }
}

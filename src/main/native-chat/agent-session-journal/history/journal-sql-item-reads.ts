import { boundedStoredJson, boundedStoredJsonSql } from '../output/journal-stored-json-bounds'
import { readJournalStoredItem } from '../items/journal-stored-output-rows'
import type Database from '../../../sqlite/sync-database'
import {
  readJournalHistoryItemsPage,
  readClaudeHistoryPrompts,
  type JournalHistoryItemsPage,
  type JournalHistoryItemsPageRequest,
  type JournalHistoryPrompt
} from './journal-history-items'
import * as history from './journal-sql-history-items'
import { readItemsByKind } from '../items/journal-items-by-kind-page'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionContextUsage } from '../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { latestStructuredAgentContextFacts } from '../../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { runningStructuredAgentSessionTurnItemBySequence } from '../../../../shared/agent-session/view/structured-agent-session-live-turn'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isAgentSessionContextClear } from '../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import {
  journalThreadGoalSource,
  type JournalThreadGoalSource
} from '../projection/journal-thread-goal-source'
import type {
  JournalItemKindsSelection,
  JournalMessageOptions,
  JournalNamedTurn,
  JournalOptionsContext
} from '../journal-reads'
import {
  journalDomainContextFloor,
  readJournalDomainContinuation,
  type JournalContinuationRead,
  type JournalContinuationReadResult
} from '../continuation/journal-sql-continuation-context'
import { readJournalDomainRestartCut, type JournalRestartCut } from './journal-sql-restart-cut'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { ClaudeJournalSnapshot } from '../../../claude/subagents/claude-subagent-journaled-identities'
import { readJournalDomainClaudeIdentities } from '../provider-history/journal-sql-claude-identities'
import type {
  JournalSqlLifecycleRead,
  JournalSqlLifecycleReadResult
} from '../item-lifecycle/journal-sql-lifecycle-reads'

/** Item reads by type and position; each names the rows it decodes, as projection reads do. */
export type JournalSqlItemRead =
  | ({
      kind: 'items-by-kind'
      running?: boolean
      agentId?: string
      afterOrdinal: number
      limit: number
    } & JournalItemKindsSelection)
  | ({ kind: 'history-items' } & JournalHistoryItemsPageRequest)
  | { kind: 'has-claude-history-items'; keys: readonly string[]; prefixes: boolean }
  | { kind: 'claude-history-prompts'; sessionId: string; uuids: readonly string[] }
  | { kind: 'canonical-item-ids'; itemIds: readonly string[] }
  | { kind: 'context-floor' }
  | { kind: 'running-turn'; root?: true }
  | { kind: 'options-context'; includeUsage: boolean }
  | { kind: 'thread-goal-source' }
  | { kind: 'claude-snapshot' }
  | { kind: 'named-turn'; turnId: string }
  | { kind: 'message-options'; clientMessageId: string }
  | JournalContinuationRead
  | { kind: 'restart-cut' }
  | JournalSqlLifecycleRead

export type JournalSqlItemReadResult =
  | { kind: 'items-by-kind'; items: AgentJournalRenderItem[]; nextOrdinal: number | null }
  | ({ kind: 'history-items' } & JournalHistoryItemsPage)
  | { kind: 'has-claude-history-items'; found: boolean }
  | { kind: 'claude-history-prompts'; prompts: readonly JournalHistoryPrompt[] }
  | { kind: 'canonical-item-ids'; items: { itemId: string; canonicalItemId: string }[] }
  | { kind: 'context-floor'; floor: AgentJournalCursor | null }
  | { kind: 'running-turn'; running: { item: AgentJournalRenderItem; turnId: string } | null }
  | { kind: 'options-context'; context: JournalOptionsContext }
  | { kind: 'thread-goal-source'; source: JournalThreadGoalSource }
  | { kind: 'claude-snapshot'; snapshot: ClaudeJournalSnapshot }
  | { kind: 'named-turn'; turn: JournalNamedTurn }
  | { kind: 'message-options'; options: JournalMessageOptions }
  | JournalContinuationReadResult
  | { kind: 'restart-cut'; cut: JournalRestartCut }
  | JournalSqlLifecycleReadResult

export type JournalDomainItemRead = Exclude<JournalSqlItemRead, JournalSqlLifecycleRead>
export type JournalDomainItemReadResult = Exclude<
  JournalSqlItemReadResult,
  JournalSqlLifecycleReadResult
>

export type JournalDomainItemTarget = { sessionId: string; epoch: string }

/** Turns and clears, newest first; ties keep the later-admitted row, as an insertion-order fold does. */
const TURN_MARKERS = `SELECT payload_json FROM journal_items INDEXED BY journal_items_turn_marker
  WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1`
const NEWEST_TURN_FIRST = 'ORDER BY sequence DESC, ordinal DESC'

/** Runs on the caller's open reader snapshot; it never writes, waits or caches. */
export function readJournalDomainItems(
  db: Database.Database,
  target: JournalDomainItemTarget,
  operation: JournalDomainItemRead
): JournalDomainItemReadResult {
  const prefix = [target.sessionId, target.epoch] as const
  switch (operation.kind) {
    case 'canonical-item-ids': {
      const canonical = journalCanonicalItemId(db, prefix)
      return {
        kind: 'canonical-item-ids',
        items: operation.itemIds.map((itemId) => ({ itemId, canonicalItemId: canonical(itemId) }))
      }
    }
    case 'history-items': {
      const canonical = journalCanonicalItemId(db, prefix)
      const removed = db.prepare(`SELECT
        EXISTS(SELECT 1 FROM journal_item_tombstones WHERE session_id=?1 AND epoch=?2 AND item_id=?3)
        OR EXISTS(SELECT 1 FROM journal_items WHERE session_id=?1 AND epoch=?2 AND item_id=?3 AND hidden=1)
        AS removed`)
      return {
        kind: 'history-items',
        ...readJournalHistoryItemsPage(
          {
            canonicalItemId: canonical,
            item: (itemId) =>
              history.withCodexToolTurn(db, prefix, journalVisibleItem(db, prefix, itemId)),
            presentationRemoved: (key) => Boolean(removed.get(...prefix, canonical(key))!.removed),
            turnsOpenedBy: (itemId) => history.journalDomainHistoryOpeners(db, prefix, itemId)
          },
          operation
        )
      }
    }
    case 'has-claude-history-items': {
      // The lower bound ends in '0'. Require digits from that position to exclude ids containing colons.
      const known = db.prepare(`SELECT 1 FROM (
        SELECT item_id AS id FROM journal_items
          WHERE session_id=?1 AND epoch=?2 AND item_id BETWEEN ?3 AND ?4
        UNION ALL SELECT item_id FROM journal_item_tombstones
          WHERE session_id=?1 AND epoch=?2 AND item_id BETWEEN ?3 AND ?4
        UNION ALL SELECT provider_item_id FROM journal_item_aliases
          WHERE session_id=?1 AND epoch=?2 AND provider_item_id BETWEEN ?3 AND ?4
      ) WHERE ?3=?4 OR substr(id, length(?3)) NOT GLOB '*[^0-9]*' LIMIT 1`)
      const found = operation.keys.some((key) =>
        operation.prefixes
          ? known.get(...prefix, `${key}0`, `${key}:`)
          : known.get(...prefix, key, key)
      )
      return { kind: 'has-claude-history-items', found }
    }
    case 'claude-history-prompts':
      return {
        kind: 'claude-history-prompts',
        prompts: readClaudeHistoryPrompts(
          history.journalDomainUserItemIds(db, prefix),
          operation.sessionId,
          operation.uuids
        )
      }
    case 'restart-cut':
      return { kind: 'restart-cut', cut: readJournalDomainRestartCut(db, target) }
    case 'continuation-context':
    case 'continuation-excerpts':
    case 'continuation-spill':
      return readJournalDomainContinuation(db, target, operation)
    case 'message-options': {
      const body = journalVisibleItem(
        db,
        prefix,
        agentJournalSubmissionKey(operation.clientMessageId)
      )?.body
      return {
        kind: 'message-options',
        options: {
          ordinaryMessage: body?.kind === 'message' && !body.command,
          runningTurn:
            readAgentJournalTurn(newestJournalDomainTurnOrClear(db, prefix)?.body)?.state ===
            'running'
        }
      }
    }
    case 'named-turn': {
      const row = db
        .prepare(`SELECT item_id FROM journal_items INDEXED BY journal_items_named_turn
        WHERE session_id=? AND epoch=? AND turn_id=? AND hidden=0
        ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1`)
        .get(...prefix, operation.turnId)
      return {
        kind: 'named-turn',
        turn: {
          scope: row ? { kind: 'turn', turnItemId: String(row.item_id) } : null,
          removed: Boolean(
            db
              .prepare(`SELECT 1 FROM journal_removed_turns
              WHERE session_id=? AND epoch=? AND turn_id=?`)
              .get(...prefix, operation.turnId)
          )
        }
      }
    }
    case 'items-by-kind':
      return { kind: 'items-by-kind', ...readItemsByKind(db, prefix, operation) }
    case 'context-floor':
      return { kind: operation.kind, floor: journalDomainContextFloor(db, target) }
    case 'running-turn': {
      const root = operation.root ? 'AND (root=1 OR context_clear=1)' : ''
      const row = db.prepare(`${TURN_MARKERS} ${root} ${NEWEST_TURN_FIRST} LIMIT 1`).get(...prefix)
      return {
        kind: 'running-turn',
        // A turn row never stores tool output.
        running: row
          ? runningStructuredAgentSessionTurnItemBySequence([JSON.parse(String(row.payload_json))])
          : null
      }
    }
    case 'options-context':
      return {
        kind: operation.kind,
        context: {
          floor: journalDomainContextFloor(db, target),
          goalSource: readThreadGoal(db, prefix),
          ...(operation.includeUsage ? { contextUsage: readContextUsage(db, prefix) } : {})
        }
      }
    case 'claude-snapshot':
      return {
        kind: 'claude-snapshot',
        snapshot: {
          ...readJournalDomainClaudeIdentities(db, prefix),
          threadGoal: readThreadGoal(db, prefix)
        }
      }
    case 'thread-goal-source':
      return { kind: 'thread-goal-source', source: readThreadGoal(db, prefix) }
  }
}

type Prefix = readonly [string, string]

/** An item's journal id: a provider echo's (a Claude turn's opener) reads as the row it aliases. */
export function journalCanonicalItemId(db: Database.Database, prefix: Prefix) {
  const alias = db.prepare(`SELECT item_id FROM journal_item_aliases
    WHERE session_id=? AND epoch=? AND provider_item_id=?`)
  return (key: string): string => {
    const row = alias.get(...prefix, key)
    return row ? String(row.item_id) : key
  }
}

export function journalVisibleItem(
  db: Database.Database,
  prefix: Prefix,
  itemId: string
): AgentJournalRenderItem | null {
  const row = db
    .prepare(`SELECT ${boundedStoredJsonSql('payload_json', 'payload_json')} FROM journal_items
    WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0`)
    .get(...prefix, itemId)
  return row ? readJournalStoredItem(db, prefix, boundedStoredJson(row, 'payload_json')) : null
}

/** The input order's newest turn: latest position, then the greatest item ID among ties. */
export function newestJournalDomainTurnOrClear(
  db: Database.Database,
  prefix: Prefix,
  skip?: (item: AgentJournalRenderItem) => boolean
): AgentJournalRenderItem | null {
  let newest: AgentJournalRenderItem | null = null
  for (const row of db
    .prepare(`SELECT payload_json FROM journal_items INDEXED BY journal_items_turn_marker
    WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1
    ORDER BY sequence DESC, sequence_index DESC`)
    .iterate(...prefix)) {
    const item = readJournalStoredItem(db, prefix, row.payload_json)
    if (
      newest &&
      (item.sequence !== newest.sequence ||
        (item.sequenceIndex ?? 0) !== (newest.sequenceIndex ?? 0))
    ) {
      break
    }
    if ((!newest || item.itemId.localeCompare(newest.itemId) > 0) && !skip?.(item)) {
      newest = item
    }
  }
  return newest
}

/** Walks back to the newest clear, stopping early once older rows can no longer change either fact. */
export function readContextUsage(db: Database.Database, prefix: Prefix): AgentSessionContextUsage {
  const turns: AgentJournalRenderItem[] = []
  let used: number | null = null
  let usedPercentageOnly = false
  let window: number | null = null
  for (const row of db.prepare(`${TURN_MARKERS} ${NEWEST_TURN_FIRST}`).iterate(...prefix)) {
    const item = readJournalStoredItem(db, prefix, row.payload_json)
    if (
      used !== null &&
      ((usedPercentageOnly && item.sequence < used) ||
        (window !== null && item.sequence < Math.min(used, window)))
    ) {
      break
    }
    turns.push(item)
    if (isAgentSessionContextClear(item.body)) {
      break
    }
    const facts = readAgentJournalTurn(item.body)?.contextUsage
    if (facts?.used) {
      if (used === null) {
        used = item.sequence
        usedPercentageOnly = facts.used.kind === 'percentage'
      } else if (item.sequence === used) {
        usedPercentageOnly &&= facts.used.kind === 'percentage'
      }
    }
    window ??= facts?.window ? item.sequence : null
  }
  return latestStructuredAgentContextFacts(turns.toReversed())
}

const readGoalRow = (db: Database.Database, prefix: Prefix) =>
  db
    .prepare(`SELECT payload_json, owner_fence FROM journal_items INDEXED BY journal_items_goal_transition
    WHERE session_id=+? AND epoch=+? AND hidden=0 AND goal_transition=1 ORDER BY sequence DESC, ordinal ASC LIMIT 1`)
    .get(...prefix)

/** The newest transition wins; on equal sequence the earlier-admitted row, as a fold scan keeps it. */
export function readJournalSqlGoalRows(db: Database.Database, prefix: Prefix) {
  const row = readGoalRow(db, prefix)
  return row ? [readJournalStoredItem(db, prefix, row.payload_json)] : []
}

function readThreadGoal(db: Database.Database, prefix: Prefix): JournalThreadGoalSource {
  const row = readGoalRow(db, prefix)
  if (!row) {
    return { goal: null, row: null }
  }
  const source = journalThreadGoalSource([readJournalStoredItem(db, prefix, row.payload_json)])
  return source.goal ? { ...source, ownerFence: Number(row.owner_fence) } : source
}

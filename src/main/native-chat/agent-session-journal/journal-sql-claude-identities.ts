import type Database from '../../sqlite/sync-database'
import type { ClaudeJournalSnapshot } from '../../claude/subagents/claude-subagent-journaled-identities'
import { createClaudeSavedSourceBlockCollector } from '../../claude/structured/journal/claude-opened-message-ids'
import {
  claudeBackgroundTaskIdentity,
  indexClaudeBackgroundTask,
  type ClaudeBackgroundTaskIndex
} from '../../claude/background-tasks/claude-background-task-identity'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalProducerLinkage } from '../../../shared/agent-session/journal/agent-session-journal-types'

/** Selected scalars and name memberships only: the last alias per parent, the floored highest attempt, the roster. */
export function readJournalDomainClaudeIdentities(
  db: Database.Database,
  prefix: readonly [string, string]
): Omit<ClaudeJournalSnapshot, 'threadGoal'> {
  // SQLite returns the bare agent column from the MAX(ordinal) row of each group.
  const canonicalByToolUse = db
    .prepare(`SELECT producer_parent_ref, producer_agent_id, MAX(ordinal) AS ordinal
    FROM journal_items INDEXED BY journal_items_producer_parent
    WHERE session_id=? AND epoch=? AND hidden=0 AND producer_parent_ref IS NOT NULL
    GROUP BY producer_parent_ref ORDER BY ordinal`)
    .all(...prefix)
    .map((row): [string, string] => [
      String(row.producer_parent_ref),
      String(row.producer_agent_id)
    ])
  const attemptByAgent = db
    .prepare(`SELECT producer_agent_id, MAX(producer_attempt) AS attempt
    FROM journal_items INDEXED BY journal_items_producer_attempt
    WHERE session_id=? AND epoch=? AND hidden=0 AND producer_agent_id IS NOT NULL
    GROUP BY producer_agent_id`)
    .all(...prefix)
    .map((row): [string, number] => [
      String(row.producer_agent_id),
      Math.max(1, Number(row.attempt))
    ])
  const subagents = db
    .prepare(`SELECT name.subagent_id FROM journal_item_subagent_names name
    JOIN journal_items item ON item.session_id=name.session_id AND item.epoch=name.epoch
      AND item.item_id=name.item_id
    WHERE name.session_id=? AND name.epoch=? AND item.hidden=0
    GROUP BY name.subagent_id ORDER BY MIN(item.ordinal)`)
    .all(...prefix)
    .map((row) => String(row.subagent_id))
  // Only items that already name a subagent, each payload read once, so this never walks the journal.
  const backgroundSubagents = db
    .prepare(`SELECT DISTINCT json_extract(block.value,'$.id') AS subagent_id
    FROM (SELECT DISTINCT item_id FROM journal_item_subagent_names
      WHERE session_id=? AND epoch=?) named
    JOIN journal_items item ON item.session_id=? AND item.epoch=? AND item.item_id=named.item_id,
      json_each(item.payload_json,'$.body.blocks') block
    WHERE item.hidden=0 AND json_extract(block.value,'$.type')='subagent'
      AND json_extract(block.value,'$.background')=1
      AND EXISTS (SELECT 1 FROM journal_item_subagent_names name
        WHERE name.session_id=item.session_id AND name.epoch=item.epoch
          AND name.item_id=item.item_id AND name.subagent_id=json_extract(block.value,'$.id'))`)
    .all(...prefix, ...prefix)
    .map((row) => String(row.subagent_id))
  const parents = new Map<string, Map<string | undefined, AgentJournalProducerLinkage>>()
  for (const row of db
    .prepare(`SELECT placement_json FROM journal_items
    INDEXED BY journal_items_producer_attempt
    WHERE session_id=? AND epoch=? AND hidden=0 AND producer_agent_id IS NOT NULL
    ORDER BY ordinal`)
    .all(...prefix)) {
    const linkage: AgentJournalProducerLinkage = JSON.parse(String(row.placement_json))
    if (linkage.agentId === undefined || linkage.producerKind !== 'agent') {
      continue
    }
    const runs = parents.get(linkage.agentId) ?? new Map()
    runs.delete(linkage.providerParentRef)
    runs.set(linkage.providerParentRef, linkage)
    parents.set(linkage.agentId, runs)
  }
  const backgrounds = new Map<string, ClaudeBackgroundTaskIndex>()
  const keyPrefix = agentJournalItemKey(claudeBackgroundTaskIdentity(''))
  for (const row of db
    .prepare(`SELECT item.item_id, item.placement_json,
    json_extract(block.value,'$.taskId') AS task_id,
    json_extract(block.value,'$.parentToolUseId') AS tool_use_id
    FROM journal_items item, json_each(item.payload_json,'$.body.blocks') block
    WHERE item.session_id=? AND item.epoch=? AND item.hidden=0
      AND item.item_id>=? AND item.item_id<? AND item.kind='message'
      AND json_extract(block.value,'$.type')='background-task'
    ORDER BY item.ordinal, CAST(block.key AS INTEGER)`)
    .all(
      ...prefix,
      keyPrefix,
      keyPrefix.slice(0, -1) + String.fromCharCode(keyPrefix.charCodeAt(keyPrefix.length - 1) + 1)
    )) {
    const taskId = String(row.task_id)
    const index = backgrounds.get(taskId) ?? { aliases: new Map() }
    indexClaudeBackgroundTask(
      index,
      String(row.item_id),
      taskId,
      row.tool_use_id === null ? undefined : String(row.tool_use_id),
      JSON.parse(String(row.placement_json))
    )
    backgrounds.set(taskId, index)
  }
  const { savedSourceBlocks, savedSourceBlocksBloom } = readSavedClaudeSourceBlocks(db, prefix)
  return {
    canonicalByToolUse,
    attemptByAgent,
    subagents,
    backgroundSubagents,
    parents: [...parents].map(([id, runs]) => [id, [...runs]]),
    backgrounds: [...backgrounds].map(([id, index]) => [
      id,
      {
        ...index,
        aliases: [...index.aliases]
      }
    ]),
    savedSourceBlocks,
    ...(savedSourceBlocksBloom ? { savedSourceBlocksBloom } : {})
  }
}

function nextPrefixBound(prefix: string): string {
  return prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)
}

/** B-tree skip-scan over `claude:<sessionId>:*` keys: one PK seek per distinct provider session. */
function findClaudeProviderSessions(
  db: Database.Database,
  prefix: readonly [string, string]
): string[] {
  const sessions: string[] = []
  let cursor = 'claude:'
  const upper = nextPrefixBound('claude:')
  const seek = db.prepare(`SELECT item_id FROM journal_items
    WHERE session_id=? AND epoch=? AND item_id>=? AND item_id<?
    ORDER BY item_id ASC LIMIT 1`)
  while (true) {
    const row = seek.get(...prefix, cursor, upper)
    if (!row) {
      break
    }
    const itemId = String(row.item_id)
    const secondColon = itemId.indexOf(':', 'claude:'.length)
    if (secondColon === -1) {
      break
    }
    const encodedSession = itemId.slice('claude:'.length, secondColon)
    const parsed = parseAgentJournalItemKey(itemId)
    if (parsed?.provider === 'claude') {
      sessions.push(parsed.sessionId)
    }
    cursor = nextPrefixBound(`claude:${encodedSession}:`)
  }
  return sessions
}

function extractBlockMessageId(itemId: string, blockPrefixLength: number): string | null {
  const tail = itemId.slice(blockPrefixLength)
  const sep = tail.lastIndexOf('%3A')
  if (sep <= 0) {
    return null
  }
  const encodedId = tail.slice(0, sep)
  if (!encodedId.includes('%')) {
    return encodedId
  }
  const parsed = parseAgentJournalItemKey(itemId)
  if (parsed?.provider !== 'claude' || !parsed.uuid.startsWith('block:')) {
    return null
  }
  const lastColon = parsed.uuid.lastIndexOf(':')
  return lastColon > 'block:'.length ? parsed.uuid.slice('block:'.length, lastColon) : null
}

/** Indexed lookup of all saved `block:<id>:<index>` message ids across all Claude provider sessions; spills into a fixed 512 KiB Bloom filter past `MAX_EXACT_SAVED_SOURCE_BLOCKS`. */
function readSavedClaudeSourceBlocks(
  db: Database.Database,
  prefix: readonly [string, string]
): {
  savedSourceBlocks: [sessionId: string, messageId: string][]
  savedSourceBlocksBloom?: Uint8Array
} {
  const collector = createClaudeSavedSourceBlockCollector()
  const range = db.prepare(`SELECT item_id FROM journal_items
    WHERE session_id=? AND epoch=? AND item_id>=? AND item_id<? AND hidden=0`)
  for (const providerSessionId of findClaudeProviderSessions(db, prefix)) {
    const blockPrefix = agentJournalItemKey({
      provider: 'claude',
      sessionId: providerSessionId,
      uuid: 'block:'
    })
    for (const row of range.iterate(...prefix, blockPrefix, nextPrefixBound(blockPrefix))) {
      const messageId = extractBlockMessageId(String(row.item_id), blockPrefix.length)
      if (messageId) {
        collector.add(providerSessionId, messageId)
      }
    }
  }
  return collector.finish()
}

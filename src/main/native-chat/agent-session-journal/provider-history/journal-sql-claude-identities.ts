import type Database from '../../../sqlite/sync-database'
import type {
  ClaudeJournalSnapshot,
  ClaudeUnansweredSend
} from '../../../claude/subagents/claude-subagent-journaled-identities'
import { MAX_RETIRED_DISPATCH_WAITERS } from '../../../claude/structured/dispatch/claude-structured-dispatch-waiters'
import { SEND_HANDED_OVER_SQL } from '../database/journal-submission-window-indexes'
import { hasJournalTableIndex } from '../database/journal-sql-index-presence'
import {
  claudeBackgroundTaskIdentity,
  indexClaudeBackgroundTask,
  type ClaudeBackgroundTaskIndex
} from '../../../claude/background-tasks/claude-background-task-identity'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalProducerLinkage } from '#shared/agent-session/journal/agent-session-journal-types'
import { isOrcaWorkerStartTool } from '#shared/cli/orca-cli-invocations'
import { claudeToolIdentity } from '../../../claude/structured/journal/claude-structured-item-translation'

/** Selected scalars and name memberships only: the last alias per parent, the floored highest attempt, the roster. */
export function readJournalDomainClaudeIdentities(
  db: Database.Database,
  prefix: JournalPrefix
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
  const launchTurnByKey = new Map<string, string>()
  const noteLaunch: NoteLaunch = (turnItemId, ...keys) => {
    for (const key of turnItemId != null ? keys : []) {
      if (key) {
        launchTurnByKey.set(key, String(turnItemId))
      }
    }
  }
  const backgroundSubagents = readBackgroundSubagents(db, prefix, noteLaunch)
  const parents = readAgentParents(db, prefix)
  const backgrounds = readBackgroundTasks(db, prefix, noteLaunch)
  const launchOriginByKey = readLaunchOrigins(db, prefix, launchTurnByKey)
  const { unansweredSends, truncated } = readUnansweredSends(db, prefix)
  return {
    canonicalByToolUse,
    attemptByAgent,
    subagents,
    backgroundSubagents: [...backgroundSubagents],
    launchOriginByKey,
    unansweredSends,
    ...(truncated ? { unansweredSendsTruncated: true } : {}),
    parents: [...parents].map(([id, runs]) => [id, [...runs]]),
    backgrounds: [...backgrounds].map(([id, index]) => [
      id,
      {
        ...index,
        aliases: [...index.aliases]
      }
    ])
  }
}

type JournalPrefix = readonly [string, string]

/** Remembers which turn launched the work known by these ids; the last note wins. */
type NoteLaunch = (turnItemId: unknown, ...keys: (string | undefined)[]) => void

/** Opens only items that already name a subagent, each payload once, so this never walks the journal. */
function readBackgroundSubagents(
  db: Database.Database,
  prefix: JournalPrefix,
  noteLaunch: NoteLaunch
): Set<string> {
  const backgroundSubagents = new Set<string>()
  for (const row of db
    .prepare(`SELECT json_extract(block.value,'$.id') AS subagent_id,
      json_extract(block.value,'$.background') AS background,
      json_extract(block.value,'$.run') AS run_id,
      item.turn_item_id AS turn_item_id
    FROM (SELECT DISTINCT item_id FROM journal_item_subagent_names
      WHERE session_id=? AND epoch=?) named
    JOIN journal_items item ON item.session_id=? AND item.epoch=? AND item.item_id=named.item_id,
      json_each(item.payload_json,'$.body.blocks') block
    WHERE item.hidden=0 AND json_extract(block.value,'$.type')='subagent'
      AND EXISTS (SELECT 1 FROM journal_item_subagent_names name
        WHERE name.session_id=item.session_id AND name.epoch=item.epoch
          AND name.item_id=item.item_id AND name.subagent_id=json_extract(block.value,'$.id'))`)
    .all(...prefix, ...prefix)) {
    const subagentId = String(row.subagent_id)
    if (Number(row.background) === 1) {
      backgroundSubagents.add(subagentId)
    }
    const runId = row.run_id === null ? undefined : String(row.run_id)
    noteLaunch(row.turn_item_id, subagentId, runId !== subagentId ? runId : undefined)
  }
  return backgroundSubagents
}

/** Per agent the newest linkage of each parent it ran under, in the order they first appeared. */
function readAgentParents(db: Database.Database, prefix: JournalPrefix) {
  const parents = new Map<string, Map<string | undefined, AgentJournalProducerLinkage>>()
  for (const row of db
    .prepare(`WITH links AS (SELECT MAX(ordinal) AS last_seen,
      MIN(MIN(ordinal)) OVER (PARTITION BY producer_agent_id) AS first_agent
    FROM journal_items
    INDEXED BY journal_items_producer_attempt
    WHERE session_id=? AND epoch=? AND hidden=0 AND producer_agent_id IS NOT NULL
    GROUP BY producer_agent_id, json_extract(placement_json,'$.providerParentRef'))
    SELECT item.placement_json FROM links CROSS JOIN journal_items item INDEXED BY journal_items_ordinal
    ON item.session_id=? AND item.epoch=? AND item.ordinal=links.last_seen
    ORDER BY first_agent,last_seen`)
    .all(...prefix, ...prefix)) {
    const linkage: AgentJournalProducerLinkage = JSON.parse(String(row.placement_json))
    if (linkage.agentId === undefined || linkage.producerKind !== 'agent') {
      continue
    }
    const runs = parents.get(linkage.agentId) ?? new Map()
    runs.set(linkage.providerParentRef, linkage)
    parents.set(linkage.agentId, runs)
  }
  return parents
}

function createWorkerStartCheck(
  db: Database.Database,
  prefix: JournalPrefix
): (turnItemId: unknown, toolUseId?: string) => boolean {
  const readTool = db.prepare(
    `SELECT json_extract(payload_json,'$.body.name') AS name, json_extract(payload_json,'$.body.input') AS input
     FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0`
  )
  return (turnItemId, toolUseId) => {
    const parsed =
      turnItemId != null && toolUseId ? parseAgentJournalItemKey(String(turnItemId)) : null
    const row =
      parsed?.provider === 'legacy' && parsed.agent === 'claude'
        ? readTool.get(
            ...prefix,
            agentJournalItemKey(claudeToolIdentity(parsed.sessionId, toolUseId!))
          )
        : undefined
    try {
      return (
        typeof row?.input === 'string' && isOrcaWorkerStartTool(row.name, JSON.parse(row.input))
      )
    } catch {
      return false
    }
  }
}

function readBackgroundTasks(
  db: Database.Database,
  prefix: JournalPrefix,
  noteLaunch: NoteLaunch
): Map<string, ClaudeBackgroundTaskIndex> {
  const isWorkerStart = createWorkerStartCheck(db, prefix)
  const backgrounds = new Map<string, ClaudeBackgroundTaskIndex>()
  const keyPrefix = agentJournalItemKey(claudeBackgroundTaskIdentity(''))
  // Unnamed, SQLite prefers the kind index and opens every message of the chat.
  for (const row of db
    .prepare(`SELECT item.item_id, item.placement_json, item.turn_item_id,
    json_extract(block.value,'$.taskId') AS task_id,
    json_extract(block.value,'$.parentToolUseId') AS tool_use_id
    FROM journal_items item INDEXED BY sqlite_autoindex_journal_items_1,
      json_each(item.payload_json,'$.body.blocks') block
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
    const toolUseId = row.tool_use_id === null ? undefined : String(row.tool_use_id)
    const index = backgrounds.get(taskId) ?? { aliases: new Map() }
    indexClaudeBackgroundTask(
      index,
      String(row.item_id),
      taskId,
      toolUseId,
      JSON.parse(String(row.placement_json))
    )
    backgrounds.set(taskId, index)
    if (!isWorkerStart(row.turn_item_id, toolUseId)) {
      noteLaunch(row.turn_item_id, taskId, toolUseId)
    }
  }
  return backgrounds
}

/** Replaces each launching turn by the turn it came from, when it names one. */
function readLaunchOrigins(
  db: Database.Database,
  prefix: JournalPrefix,
  launchTurnByKey: ReadonlyMap<string, string>
): [string, string][] {
  const readOrigin = launchTurnByKey.size
    ? db.prepare(
        `SELECT json_extract(payload_json,'$.body.originTurnItemId') AS origin FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0`
      )
    : null
  const rootByTurn = new Map<string, string>()
  return [...launchTurnByKey].map(([key, turnId]) => {
    let root = rootByTurn.get(turnId)
    if (!root) {
      const origin = readOrigin?.get(...prefix, turnId)?.origin
      root = typeof origin === 'string' && origin.length > 0 ? origin : turnId
      rootByTurn.set(turnId, root)
    }
    return [key, root]
  })
}

/** Before the deferred index builds on an upgraded DB, only the newest unsettled rows are searched. */
function readUnansweredSends(
  db: Database.Database,
  prefix: JournalPrefix
): { unansweredSends: ClaudeUnansweredSend[]; truncated: boolean } {
  const hasHandedOverIndex = hasJournalTableIndex(
    db,
    'journal_submission_attempts',
    'journal_submission_unsettled_handed_over'
  )
  const rows = db
    .prepare(
      hasHandedOverIndex
        ? `SELECT message_id, submitted_at FROM journal_submission_attempts
    INDEXED BY journal_submission_unsettled_handed_over
    WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state IN ('pending','unknown')
      AND ${SEND_HANDED_OVER_SQL} IS NOT NULL
    ORDER BY ordinal DESC, message_id DESC LIMIT ?`
        : `SELECT message_id, submitted_at, ${SEND_HANDED_OVER_SQL} AS handed_over_at
      FROM journal_submission_attempts
      INDEXED BY journal_submission_unsettled
      WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state IN ('pending','unknown')
      ORDER BY ordinal DESC, message_id DESC LIMIT ?`
    )
    .all(...prefix, MAX_RETIRED_DISPATCH_WAITERS + 1)
  const handedOver = hasHandedOverIndex ? rows : rows.filter((row) => row.handed_over_at !== null)
  return {
    unansweredSends: handedOver.toReversed().map((row) => ({
      clientMessageId: String(row.message_id),
      requestedAt: Number(row.submitted_at)
    })),
    truncated: !hasHandedOverIndex && rows.length > MAX_RETIRED_DISPATCH_WAITERS
  }
}

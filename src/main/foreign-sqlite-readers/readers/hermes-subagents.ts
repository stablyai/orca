import { existsSync } from 'node:fs'
import type { NativeChatSubagentState } from '#shared/native-chat/native-chat-types'
import { readHermesConversation } from '../../ai-vault/scanners/hermes/hermes-state-db-conversations'
import {
  readHermesSchema,
  type HermesSchema
} from '../../ai-vault/scanners/hermes/hermes-state-db-schema'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { tableExists } from '../../sqlite/sqlite-schema-probes'
import SyncDatabase from '../../sqlite/sync-database'
import type {
  HermesSubagentMessageDelta,
  HermesSubagentSnapshot,
  HermesSubagentsQuery,
  HermesSubagentsReadResult
} from '../hermes-subagents-result'
import {
  fallbackLabelFromUserText,
  prepareHermesChildMessageQuery,
  prepareMaxMessageCursorQuery,
  readHermesChildMessages,
  readMaxMessageCursors
} from './hermes-subagent-messages'
import {
  collectHermesSubagents,
  stringField,
  type SubagentSessionRow
} from './hermes-subagent-tree'

const LOCAL_POLICY_PREFIX = 'gateway.local_policy.v1:'

type ResumableRow = {
  subagent_id: string
  state: string
  record_json: string | null
}

type DelegationOutcome = {
  status?: string
  error?: string
}

function numberField(record: Record<string, unknown> | null, key: string): number | undefined {
  const value = record?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function collectParentSessionIds(
  db: SyncDatabase,
  schema: HermesSchema,
  parentSessionId: string
): Set<string> {
  const ids = new Set<string>([parentSessionId])
  const conversation = readHermesConversation(db, schema, parentSessionId)
  if (conversation) {
    for (const segment of conversation.segments) {
      ids.add(segment.id)
    }
  }
  if (schema.hasStateMeta) {
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query projects value column.
      const stored = db
        .prepare('SELECT value FROM state_meta WHERE key = ?')
        .get(`${LOCAL_POLICY_PREFIX}${parentSessionId}`) as { value?: unknown } | undefined
      const receipt = typeof stored?.value === 'string' ? parseJsonObject(stored.value) : null
      if (Array.isArray(receipt?.lineage)) {
        for (const id of receipt.lineage) {
          if (typeof id === 'string' && id) {
            ids.add(id)
          }
        }
      }
    } catch {
      // Ignore unreadable state_meta; direct parentSessionId and conversation segments remain valid.
    }
  }
  return ids
}

function readResumableRows(
  db: SyncDatabase,
  subagentIds: readonly string[]
): Map<string, ResumableRow> {
  const result = new Map<string, ResumableRow>()
  if (subagentIds.length === 0) {
    return result
  }
  try {
    if (!tableExists(db, 'resumable_subagents')) {
      return result
    }
    const placeholders = subagentIds.map(() => '?').join(',')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query projects ResumableRow columns.
    const rows = db
      .prepare(
        `SELECT subagent_id, state, record_json FROM resumable_subagents WHERE subagent_id IN (${placeholders})`
      )
      .all(...subagentIds) as ResumableRow[]
    for (const row of rows) {
      result.set(row.subagent_id, row)
    }
  } catch {
    // Optional table schema drift must not break core sessions/messages subagent reads.
  }
  return result
}

function readDelegationOutcomes(
  db: SyncDatabase,
  rootSessionIds: ReadonlySet<string>
): Map<string, DelegationOutcome> {
  const outcomes = new Map<string, DelegationOutcome>()
  if (rootSessionIds.size === 0) {
    return outcomes
  }
  try {
    if (!tableExists(db, 'async_delegations')) {
      return outcomes
    }
    const ids = [...rootSessionIds]
    const placeholders = ids.map(() => '?').join(',')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query projects event_json/result_json.
    const rows = db
      .prepare(
        `SELECT event_json, result_json FROM async_delegations
         WHERE parent_session_id IN (${placeholders}) OR origin_session_id IN (${placeholders})
         ORDER BY dispatched_at DESC LIMIT 32`
      )
      .all(...ids, ...ids) as { event_json?: string | null; result_json?: string | null }[]

    const ingest = (raw: string | null | undefined): void => {
      const parsed = raw ? parseJsonObject(raw) : null
      const results = Array.isArray(parsed?.results) ? parsed.results : []
      for (const item of results) {
        const record = asRecord(item)
        const sid = stringField(record, 'subagent_id')
        if (!sid || outcomes.has(sid)) {
          continue
        }
        const status = stringField(record, 'status')
        const error = stringField(record, 'error')
        if (status || error) {
          outcomes.set(sid, { ...(status ? { status } : {}), ...(error ? { error } : {}) })
        }
      }
    }

    for (const row of rows) {
      ingest(row.result_json)
      ingest(row.event_json)
    }
  } catch {
    // Optional table schema drift must not break core sessions/messages subagent reads.
  }
  return outcomes
}

function resolveChildState(
  tip: SubagentSessionRow,
  resumable: ResumableRow | undefined,
  resumableDoc: Record<string, unknown> | null,
  delegation: DelegationOutcome | undefined
): { state: NativeChatSubagentState; error?: string } {
  const errorText =
    delegation?.error ??
    stringField(resumableDoc, 'failure_reason') ??
    (stringField(resumableDoc, 'outcome') === 'timeout' ? 'Timed out' : undefined)

  if (resumable) {
    if (resumable.state === 'running' || resumable.state === 'claimed') {
      return { state: 'working' }
    }
    if (resumable.state === 'completed') {
      return { state: 'completed' }
    }
    if (resumable.state === 'stopped') {
      return { state: 'stopped' }
    }
    const outcome = stringField(resumableDoc, 'outcome') ?? delegation?.status
    if (outcome === 'completed') {
      return { state: 'completed' }
    }
    if (outcome === 'interrupted' || outcome === 'cancelled' || outcome === 'stopped') {
      return { state: 'stopped' }
    }
    if (outcome === 'unknown') {
      return { state: 'unverifiable' }
    }
    return { state: 'failed', ...(errorText ? { error: errorText } : {}) }
  }

  if (tip.ended_at === null) {
    return { state: 'working' }
  }
  const status = delegation?.status ?? tip.end_reason ?? ''
  if (status === 'interrupted' || status === 'cancelled' || status === 'stopped') {
    return { state: 'stopped' }
  }
  if (status === 'failed' || status === 'error' || status === 'timeout') {
    return {
      state: 'failed',
      ...(errorText || status === 'timeout' ? { error: errorText ?? 'Timed out' } : {})
    }
  }
  return { state: 'completed' }
}

function sumTokens(segments: readonly SubagentSessionRow[]): number {
  let total = 0
  // Hermes counts cache reads and writes as input. Reasoning is already part of output.
  for (const seg of segments) {
    total +=
      (seg.input_tokens ?? 0) +
      (seg.output_tokens ?? 0) +
      (seg.cache_read_tokens ?? 0) +
      (seg.cache_write_tokens ?? 0)
  }
  return Math.max(0, Math.trunc(total))
}

function hasUnreadMessages(
  maxCursors: Readonly<Record<string, number>>,
  seenCursors: Readonly<Record<string, number>>
): boolean {
  for (const [segmentId, maxId] of Object.entries(maxCursors)) {
    if (maxId > (seenCursors[segmentId] ?? 0)) {
      return true
    }
  }
  return false
}

/** Open only in a worker: reads delegated Hermes subagents and incremental messages from state.db. */
export function readHermesSubagents(query: HermesSubagentsQuery): HermesSubagentsReadResult {
  if (!existsSync(query.dbPath)) {
    return { status: 'missing', children: [] }
  }
  let db: SyncDatabase | null = null
  try {
    db = new SyncDatabase(query.dbPath, {
      foreignReadOnly: true,
      fileMustExist: true,
      timeout: 250
    })
    const schema = readHermesSchema(db, query.dbPath)
    if (!schema) {
      return { status: 'unreadable', children: [] }
    }
    const rootIds = collectParentSessionIds(db, schema, query.parentSessionId)
    const activeChildIds = new Set(query.activeChildIds ?? [])
    const { children: logicalChildren, activeTruncated } = collectHermesSubagents(
      db,
      schema,
      rootIds,
      activeChildIds
    )
    if (logicalChildren.length === 0) {
      return { status: 'ok', children: [] }
    }
    const subagentIds = logicalChildren.flatMap((child) =>
      child.subagentId ? [child.subagentId] : []
    )
    const resumableById = readResumableRows(db, subagentIds)
    const delegationById = readDelegationOutcomes(db, rootIds)
    const skipTerminalSet = new Set(query.skipTerminalIds ?? [])
    const maxCursorStmt = prepareMaxMessageCursorQuery(db)
    const messageStmt = prepareHermesChildMessageQuery(db, schema)

    const snapshots: HermesSubagentSnapshot[] = logicalChildren.map((child) => {
      const tip = child.segments.at(-1)!
      const startedAt = child.segments[0]!.started_at
      const segmentIds = child.segments.map((seg) => seg.id)
      const resumable = child.subagentId ? resumableById.get(child.subagentId) : undefined
      const resumableDoc = resumable?.record_json ? parseJsonObject(resumable.record_json) : null
      const delegation = child.subagentId ? delegationById.get(child.subagentId) : undefined
      const { state, error } = resolveChildState(tip, resumable, resumableDoc, delegation)
      const isTerminal = state !== 'working' && state !== 'idle'
      const endedAt =
        tip.ended_at ??
        numberField(resumableDoc, 'completed_at') ??
        numberField(resumableDoc, 'updated_at')
      const historicalCutoff = endedAt ?? startedAt
      const isHistoricalOnSeed =
        query.seed === true &&
        isTerminal &&
        (query.seedBeforeSec === undefined || historicalCutoff < query.seedBeforeSec)
      const emptyMessages: HermesSubagentMessageDelta[] = []
      let drained: {
        messages: HermesSubagentMessageDelta[]
        nextCursors: Record<string, number>
        hasMoreMessages: boolean
        firstUserText?: string
      }
      if (isHistoricalOnSeed) {
        drained = {
          messages: emptyMessages,
          nextCursors: readMaxMessageCursors(maxCursorStmt, segmentIds),
          hasMoreMessages: false
        }
      } else if (isTerminal && skipTerminalSet.has(child.id)) {
        const maxCursors = readMaxMessageCursors(maxCursorStmt, segmentIds)
        drained = hasUnreadMessages(maxCursors, query.messageCursors)
          ? readHermesChildMessages(messageStmt, segmentIds, query.messageCursors)
          : { messages: emptyMessages, nextCursors: maxCursors, hasMoreMessages: false }
      } else {
        drained = readHermesChildMessages(messageStmt, segmentIds, query.messageCursors)
      }
      const label =
        stringField(resumableDoc, 'goal') ??
        tip.title?.trim() ??
        fallbackLabelFromUserText(drained.firstUserText)
      return {
        id: child.id,
        ...(child.parentId ? { parentId: child.parentId } : {}),
        ...(child.subagentId ? { subagentId: child.subagentId } : {}),
        segmentIds,
        startedAt,
        ...(endedAt !== undefined ? { endedAt } : {}),
        ...(tip.last_activity_at !== null ? { lastActivityAt: tip.last_activity_at } : {}),
        state,
        ...(label ? { label } : {}),
        ...(error ? { error } : {}),
        tokens: sumTokens(child.segments),
        messages: drained.messages,
        nextCursors: drained.nextCursors,
        hasMoreMessages: drained.hasMoreMessages
      }
    })
    return {
      status: 'ok',
      children: snapshots,
      ...(activeTruncated ? { activeTruncated: true } : {})
    }
  } catch {
    return { status: 'unreadable', children: [] }
  } finally {
    try {
      db?.close()
    } catch {
      // A close failure cannot change the read-only result already collected.
    }
  }
}

import { existsSync } from 'node:fs'
import type { NativeChatSubagentState } from '#shared/native-chat/native-chat-types'
import { readHermesConversation } from '../../ai-vault/scanners/hermes/hermes-state-db-conversations'
import {
  readHermesSchema,
  type HermesSchema
} from '../../ai-vault/scanners/hermes/hermes-state-db-schema'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { tableExists } from '../../opencode-usage/schema-helpers'
import SyncDatabase from '../../sqlite/sync-database'
import type {
  HermesSubagentMessageDelta,
  HermesSubagentSnapshot,
  HermesSubagentsQuery,
  HermesSubagentsReadResult
} from '../hermes-subagents-result'
import {
  fallbackLabelFromUserText,
  readHermesChildMessages,
  readMaxMessageCursors
} from './hermes-subagent-messages'

const MAX_DEPTH = 8
const MAX_CHILDREN = 64
const LOCAL_POLICY_PREFIX = 'gateway.local_policy.v1:'

const SESSION_QUERY_COLUMNS = [
  'id',
  'parent_session_id',
  'started_at',
  'source',
  'model_config',
  'title',
  'ended_at',
  'end_reason',
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_write_tokens',
  'reasoning_tokens'
] as const

type SubagentSessionRow = {
  id: string
  parent_session_id: string | null
  started_at: number
  source: string | null
  model_config: string | null
  title: string | null
  ended_at: number | null
  end_reason: string | null
  input_tokens: number | null
  output_tokens: number | null
  cache_read_tokens: number | null
  cache_write_tokens: number | null
  reasoning_tokens: number | null
}

type ResumableRow = {
  subagent_id: string
  state: string
  stop_cause: string | null
  record_json: string | null
}

type DelegationOutcome = {
  status?: string
  error?: string
}

type LogicalChild = {
  id: string
  parentId?: string
  subagentId?: string
  segments: SubagentSessionRow[]
}

function selectColumns(schema: HermesSchema): string {
  return SESSION_QUERY_COLUMNS.map((col) =>
    schema.sessions.has(col) ? col : `NULL AS ${col}`
  ).join(', ')
}

function readModelConfig(row: SubagentSessionRow): Record<string, unknown> | null {
  return row.model_config ? parseJsonObject(row.model_config) : null
}

function stringField(record: Record<string, unknown> | null, key: string): string | undefined {
  const value = record?.[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function isDelegatedChild(row: SubagentSessionRow, parentId: string): boolean {
  const config = readModelConfig(row)
  if (config?._branched_from !== undefined && config._branched_from !== null) {
    return false
  }
  if (config?._reset_from !== undefined && config._reset_from !== null) {
    return false
  }
  return row.source === 'subagent' || stringField(config, '_delegate_from') === parentId
}

function isSubagentContinuation(child: SubagentSessionRow, parent: SubagentSessionRow): boolean {
  if (parent.end_reason !== 'compression' || child.source === 'tool') {
    return false
  }
  const config = readModelConfig(child)
  if (
    stringField(config, '_branched_from') === parent.id ||
    stringField(config, '_reset_from') === parent.id ||
    stringField(config, '_delegate_from') === parent.id
  ) {
    return false
  }
  const parentSubId = stringField(readModelConfig(parent), '_subagent_id')
  const childSubId = stringField(config, '_subagent_id')
  return !(parentSubId && childSubId && parentSubId !== childSubId)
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
  }
  return ids
}

function collectSubagents(
  db: SyncDatabase,
  schema: HermesSchema,
  rootSessionIds: ReadonlySet<string>
): LogicalChild[] {
  const select = selectColumns(schema)
  const byParent = db.prepare(
    `SELECT ${select} FROM sessions WHERE parent_session_id = ? ORDER BY started_at ASC, id ASC`
  )
  const children: LogicalChild[] = []
  const byLogicalId = new Map<string, LogicalChild>()
  const seenSessions = new Set<string>(rootSessionIds)

  const registerLogical = (row: SubagentSessionRow, parentLogicalId?: string): LogicalChild => {
    const config = readModelConfig(row)
    const subagentId = stringField(config, '_subagent_id')
    const logicalId = subagentId ?? row.id
    const existing = byLogicalId.get(logicalId)
    if (existing) {
      existing.segments.push(row)
      return existing
    }
    const created: LogicalChild = {
      id: logicalId,
      ...(parentLogicalId && parentLogicalId !== logicalId ? { parentId: parentLogicalId } : {}),
      ...(subagentId ? { subagentId } : {}),
      segments: [row]
    }
    byLogicalId.set(logicalId, created)
    children.push(created)
    return created
  }

  const queue: {
    sessionRow?: SubagentSessionRow
    sessionId: string
    owner?: LogicalChild
    depth: number
  }[] = [...rootSessionIds].map((sessionId) => ({ sessionId, depth: 0 }))

  while (queue.length > 0 && children.length < MAX_CHILDREN) {
    const current = queue.shift()!
    if (current.depth >= MAX_DEPTH) {
      continue
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selectColumns projects SubagentSessionRow.
    const rows = byParent.all(current.sessionId) as SubagentSessionRow[]
    for (const row of rows) {
      if (seenSessions.has(row.id)) {
        continue
      }
      if (current.owner && current.sessionRow && isSubagentContinuation(row, current.sessionRow)) {
        seenSessions.add(row.id)
        current.owner.segments.push(row)
        queue.push({
          sessionRow: row,
          sessionId: row.id,
          owner: current.owner,
          depth: current.depth + 1
        })
        continue
      }
      if (!isDelegatedChild(row, current.sessionId)) {
        continue
      }
      if (children.length >= MAX_CHILDREN) {
        break
      }
      seenSessions.add(row.id)
      const logical = registerLogical(row, current.owner?.id)
      queue.push({
        sessionRow: row,
        sessionId: row.id,
        owner: logical,
        depth: current.depth + 1
      })
    }
  }
  return children
}

function readResumableRows(
  db: SyncDatabase,
  subagentIds: readonly string[]
): Map<string, ResumableRow> {
  const result = new Map<string, ResumableRow>()
  if (subagentIds.length === 0 || !tableExists(db, 'resumable_subagents')) {
    return result
  }
  const placeholders = subagentIds.map(() => '?').join(',')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query projects ResumableRow columns.
  const rows = db
    .prepare(
      `SELECT subagent_id, state, stop_cause, record_json FROM resumable_subagents WHERE subagent_id IN (${placeholders})`
    )
    .all(...subagentIds) as ResumableRow[]
  for (const row of rows) {
    result.set(row.subagent_id, row)
  }
  return result
}

function readDelegationOutcomes(
  db: SyncDatabase,
  rootSessionIds: ReadonlySet<string>
): Map<string, DelegationOutcome> {
  const outcomes = new Map<string, DelegationOutcome>()
  if (rootSessionIds.size === 0 || !tableExists(db, 'async_delegations')) {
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
  for (const seg of segments) {
    total +=
      (seg.input_tokens ?? 0) +
      (seg.output_tokens ?? 0) +
      (seg.cache_read_tokens ?? 0) +
      (seg.cache_write_tokens ?? 0) +
      (seg.reasoning_tokens ?? 0)
  }
  return Math.max(0, Math.trunc(total))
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
    const logicalChildren = collectSubagents(db, schema, rootIds)
    if (logicalChildren.length === 0) {
      return { status: 'ok', children: [] }
    }
    const subagentIds = logicalChildren.flatMap((child) =>
      child.subagentId ? [child.subagentId] : []
    )
    const resumableById = readResumableRows(db, subagentIds)
    const delegationById = readDelegationOutcomes(db, rootIds)

    const snapshots: HermesSubagentSnapshot[] = logicalChildren.map((child) => {
      const tip = child.segments.at(-1)!
      const segmentIds = child.segments.map((seg) => seg.id)
      const resumable = child.subagentId ? resumableById.get(child.subagentId) : undefined
      const resumableDoc = resumable?.record_json ? parseJsonObject(resumable.record_json) : null
      const delegation = child.subagentId ? delegationById.get(child.subagentId) : undefined
      const { state, error } = resolveChildState(tip, resumable, resumableDoc, delegation)
      const skipHistoricalBodies = query.seed === true && state !== 'working' && state !== 'idle'
      const emptyMessages: HermesSubagentMessageDelta[] = []
      const drained = skipHistoricalBodies
        ? {
            messages: emptyMessages,
            nextCursors: readMaxMessageCursors(db!, segmentIds),
            hasMoreMessages: false,
            firstUserText: undefined
          }
        : readHermesChildMessages(db!, schema, segmentIds, query.messageCursors)
      const label =
        stringField(resumableDoc, 'goal') ??
        tip.title?.trim() ??
        fallbackLabelFromUserText(drained.firstUserText)
      return {
        id: child.id,
        ...(child.parentId ? { parentId: child.parentId } : {}),
        segmentIds,
        state,
        ...(label ? { label } : {}),
        ...(error ? { error } : {}),
        tokens: sumTokens(child.segments),
        messages: drained.messages,
        nextCursors: drained.nextCursors,
        hasMoreMessages: drained.hasMoreMessages
      }
    })
    return { status: 'ok', children: snapshots }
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

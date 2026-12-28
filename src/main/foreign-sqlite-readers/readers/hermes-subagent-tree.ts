import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import type { HermesSchema } from '../../ai-vault/scanners/hermes/hermes-state-db-schema'
import type SyncDatabase from '../../sqlite/sync-database'

const MAX_DEPTH = 8
const MAX_CHILDREN = 64
const MAX_COMPRESSION_HOPS = 32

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

export type SubagentSessionRow = {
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

export type LogicalChild = {
  id: string
  parentId?: string
  subagentId?: string
  segments: SubagentSessionRow[]
}

type DeferredChild = {
  row: SubagentSessionRow
  parentLogicalId?: string
  subagentId?: string
  logicalId: string
  depth: number
}

function selectColumns(schema: HermesSchema): string {
  return SESSION_QUERY_COLUMNS.map((col) =>
    schema.sessions.has(col) ? col : `NULL AS ${col}`
  ).join(', ')
}

function readModelConfig(row: SubagentSessionRow): Record<string, unknown> | null {
  return row.model_config ? parseJsonObject(row.model_config) : null
}

export function stringField(
  record: Record<string, unknown> | null,
  key: string
): string | undefined {
  const value = record?.[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function isDelegatedChild(
  row: SubagentSessionRow,
  config: Record<string, unknown> | null,
  parentId: string
): boolean {
  if (config?._branched_from !== undefined && config._branched_from !== null) {
    return false
  }
  if (config?._reset_from !== undefined && config._reset_from !== null) {
    return false
  }
  return row.source === 'subagent' || stringField(config, '_delegate_from') === parentId
}

function isSubagentContinuation(
  child: SubagentSessionRow,
  childConfig: Record<string, unknown> | null,
  parent: SubagentSessionRow
): boolean {
  if (parent.end_reason !== 'compression' || child.source === 'tool') {
    return false
  }
  if (
    stringField(childConfig, '_branched_from') === parent.id ||
    stringField(childConfig, '_reset_from') === parent.id ||
    stringField(childConfig, '_delegate_from') === parent.id
  ) {
    return false
  }
  const parentSubId = stringField(readModelConfig(parent), '_subagent_id')
  const childSubId = stringField(childConfig, '_subagent_id')
  return !(parentSubId && childSubId && parentSubId !== childSubId)
}

function compareSegments(left: SubagentSessionRow, right: SubagentSessionRow): number {
  return (
    left.started_at - right.started_at || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  )
}

function compareDeferredAsc(left: DeferredChild, right: DeferredChild): number {
  const leftRecency = left.row.ended_at ?? left.row.started_at
  const rightRecency = right.row.ended_at ?? right.row.started_at
  if (leftRecency !== rightRecency) {
    return leftRecency - rightRecency
  }
  if (left.row.started_at !== right.row.started_at) {
    return left.row.started_at - right.row.started_at
  }
  return left.row.id < right.row.id ? -1 : left.row.id > right.row.id ? 1 : 0
}

export function collectHermesSubagents(
  db: SyncDatabase,
  schema: HermesSchema,
  rootSessionIds: ReadonlySet<string>,
  activeChildIds: ReadonlySet<string>
): { children: LogicalChild[]; activeTruncated: boolean } {
  const select = selectColumns(schema)
  // Prioritize live rows first, then most recently ended rows, before draining deferred finished history.
  const endedOrder = schema.sessions.has('ended_at')
    ? 'CASE WHEN ended_at IS NULL THEN 0 ELSE 1 END ASC, COALESCE(ended_at, started_at) DESC, '
    : ''
  const byParent = db.prepare(
    `SELECT ${select} FROM sessions WHERE parent_session_id = ? ORDER BY ${endedOrder}started_at DESC, id DESC`
  )
  const children: LogicalChild[] = []
  const byLogicalId = new Map<string, LogicalChild>()
  const seenSessions = new Set<string>(rootSessionIds)
  const probedRows = new Map<string, SubagentSessionRow[]>()
  let activeTruncated = false

  const queryChildren = (sessionId: string, cache: boolean): SubagentSessionRow[] => {
    const cached = probedRows.get(sessionId)
    if (cached) {
      if (!cache) {
        probedRows.delete(sessionId)
      }
      return cached
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selectColumns projects SubagentSessionRow.
    const rows = byParent.all(sessionId) as SubagentSessionRow[]
    if (cache) {
      probedRows.set(sessionId, rows)
    }
    return rows
  }

  const hasLiveContinuation = (startRow: SubagentSessionRow): boolean => {
    let current = startRow
    const visited = new Set<string>([startRow.id])
    for (
      let hop = 0;
      hop < MAX_COMPRESSION_HOPS && current.end_reason === 'compression';
      hop += 1
    ) {
      const next = queryChildren(current.id, true).find(
        (candidate) =>
          !visited.has(candidate.id) &&
          !seenSessions.has(candidate.id) &&
          isSubagentContinuation(candidate, readModelConfig(candidate), current)
      )
      if (!next) {
        return false
      }
      if (next.ended_at === null) {
        return true
      }
      visited.add(next.id)
      current = next
    }
    return false
  }

  const registerLogical = (
    row: SubagentSessionRow,
    parentLogicalId: string | undefined,
    subagentId: string | undefined,
    logicalId: string
  ): LogicalChild | null => {
    const existing = byLogicalId.get(logicalId)
    if (existing) {
      existing.segments.push(row)
      return existing
    }
    if (children.length >= MAX_CHILDREN) {
      return null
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

  const activeQueue: {
    sessionRow?: SubagentSessionRow
    sessionId: string
    owner?: LogicalChild
    depth: number
  }[] = [...rootSessionIds].map((sessionId) => ({ sessionId, depth: 0 }))
  const deferred: DeferredChild[] = []
  let deferredDirty = false

  // Drain live and tracked-active subtrees across all roots and depths before allocating slots to finished rows.
  const drainActive = (): void => {
    while (activeQueue.length > 0) {
      const current = activeQueue.shift()!
      if (current.depth >= MAX_DEPTH) {
        continue
      }
      const rows = queryChildren(current.sessionId, false)
      for (const row of rows) {
        if (seenSessions.has(row.id)) {
          continue
        }
        const config = readModelConfig(row)
        if (
          current.owner &&
          current.sessionRow &&
          isSubagentContinuation(row, config, current.sessionRow)
        ) {
          seenSessions.add(row.id)
          current.owner.segments.push(row)
          activeQueue.push({
            sessionRow: row,
            sessionId: row.id,
            owner: current.owner,
            // Compression rotations stay at the same delegation depth.
            depth: current.depth
          })
          continue
        }
        if (!isDelegatedChild(row, config, current.sessionId)) {
          continue
        }
        const subagentId = stringField(config, '_subagent_id')
        const logicalId = subagentId ?? row.id
        const isLive =
          row.ended_at === null || (row.end_reason === 'compression' && hasLiveContinuation(row))
        if (isLive || byLogicalId.has(logicalId) || activeChildIds.has(logicalId)) {
          const logical = registerLogical(row, current.owner?.id, subagentId, logicalId)
          if (!logical) {
            activeTruncated = true
            continue
          }
          seenSessions.add(row.id)
          activeQueue.push({
            sessionRow: row,
            sessionId: row.id,
            owner: logical,
            depth: current.depth + 1
          })
        } else {
          deferred.push({
            row,
            parentLogicalId: current.owner?.id,
            subagentId,
            logicalId,
            depth: current.depth + 1
          })
          deferredDirty = true
        }
      }
    }
  }

  drainActive()
  while (deferred.length > 0) {
    if (deferredDirty) {
      deferred.sort(compareDeferredAsc)
      deferredDirty = false
    }
    const entry = deferred.pop()!
    const logical = registerLogical(
      entry.row,
      entry.parentLogicalId,
      entry.subagentId,
      entry.logicalId
    )
    if (!logical) {
      // History-only truncation cannot omit a tracked active child or its ancestors.
      continue
    }
    seenSessions.add(entry.row.id)
    activeQueue.push({
      sessionRow: entry.row,
      sessionId: entry.row.id,
      owner: logical,
      depth: entry.depth
    })
    drainActive()
  }

  for (const child of children) {
    if (child.segments.length > 1) {
      child.segments.sort(compareSegments)
    }
  }
  children.sort((left, right) => compareSegments(left.segments[0]!, right.segments[0]!))
  return { children, activeTruncated }
}

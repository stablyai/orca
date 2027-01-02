import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import type { HermesSchema } from '../../ai-vault/scanners/hermes/hermes-state-db-schema'
import type SyncDatabase from '../../sqlite/sync-database'

const MAX_DEPTH = 8
const MAX_CHILDREN = 64
const MAX_LIVE_SEED_SESSIONS = 512
const MAX_ANCESTOR_HOPS = 256

const SESSION_QUERY_COLUMNS = [
  'id',
  'parent_session_id',
  'started_at',
  'source',
  'model_config',
  'title',
  'ended_at',
  'end_reason',
  'last_activity_at',
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_write_tokens'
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
  last_activity_at: number | null
  input_tokens: number | null
  output_tokens: number | null
  cache_read_tokens: number | null
  cache_write_tokens: number | null
}

type LogicalChild = {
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

// The last segment supplies the child's state. A compression link is stronger
// evidence than timestamps, which may tie or move backwards between writes.
function orderSegments(segments: SubagentSessionRow[]): SubagentSessionRow[] {
  // Traversal already visits each parent before its continuation.
  if (segments.every((row, i) => i === 0 || row.parent_session_id === segments[i - 1]!.id)) {
    return segments
  }

  // Separate attempts can share a subagent ID. Keep the time order for
  // unrelated rows, emitting any missing ancestors before each row.
  const pending = new Map(segments.map((row) => [row.id, row]))
  const ordered: SubagentSessionRow[] = []
  for (const row of segments.sort(compareSegments)) {
    const chain: SubagentSessionRow[] = []
    let next: SubagentSessionRow | undefined = row
    while (next && pending.delete(next.id)) {
      chain.push(next)
      next = next.parent_session_id ? pending.get(next.parent_session_id) : undefined
    }
    while (chain.length) {
      ordered.push(chain.pop()!)
    }
  }
  return ordered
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

/** Find session IDs along ancestor paths from open (ended_at IS NULL) descendants up to rootSessionIds. */
function collectLiveLineageSessionIds(
  db: SyncDatabase,
  schema: HermesSchema,
  rootSessionIds: ReadonlySet<string>
): Set<string> {
  const ids = new Set<string>()
  if (rootSessionIds.size === 0 || !schema.sessions.has('ended_at')) {
    return ids
  }
  const roots = [...rootSessionIds]
  const valuesSql = roots.map(() => '(?)').join(', ')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query projects id column.
  const rows = db
    .prepare(
      `WITH RECURSIVE roots(id) AS (
         VALUES ${valuesSql}
       ),
       live_seeds(id, parent_session_id) AS (
         SELECT id, parent_session_id
         FROM sessions
         WHERE ended_at IS NULL
           AND parent_session_id IS NOT NULL
           AND id NOT IN (SELECT id FROM roots)
         ORDER BY started_at DESC, id DESC
         LIMIT ${MAX_LIVE_SEED_SESSIONS}
       ),
       upward(id, parent_session_id, origin_id, hops) AS (
         SELECT id, parent_session_id, id, 0
         FROM live_seeds
         UNION ALL
         SELECT s.id, s.parent_session_id, u.origin_id, u.hops + 1
         FROM sessions s
         JOIN upward u ON s.id = u.parent_session_id
         WHERE u.parent_session_id IS NOT NULL
           AND u.hops < ${MAX_ANCESTOR_HOPS}
           AND u.parent_session_id NOT IN (SELECT id FROM roots)
       ),
       matching_origins(origin_id) AS (
         SELECT DISTINCT origin_id
         FROM upward
         WHERE parent_session_id IN (SELECT id FROM roots)
       )
       SELECT DISTINCT u.id
       FROM upward u
       JOIN matching_origins m ON m.origin_id = u.origin_id`
    )
    .all(...roots) as { id: string }[]
  for (const row of rows) {
    ids.add(row.id)
  }
  return ids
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
  const liveLineageIds = collectLiveLineageSessionIds(db, schema, rootSessionIds)
  const children: LogicalChild[] = []
  const byLogicalId = new Map<string, LogicalChild>()
  const seenSessions = new Set<string>(rootSessionIds)
  let activeTruncated = false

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
      // Hermes stores _subagent_id only on the child's first turn, so an id built from it would change.
      id: row.id,
      ...(parentLogicalId ? { parentId: parentLogicalId } : {}),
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

  // Drain live, live-ancestor, and tracked-active subtrees across all roots and depths before finished history.
  const drainActive = (): void => {
    while (activeQueue.length > 0) {
      const current = activeQueue.shift()!
      if (current.depth >= MAX_DEPTH) {
        continue
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selectColumns projects SubagentSessionRow.
      const rows = byParent.all(current.sessionId) as SubagentSessionRow[]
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
        const isPriority =
          row.ended_at === null ||
          liveLineageIds.has(row.id) ||
          byLogicalId.has(logicalId) ||
          activeChildIds.has(row.id)
        if (isPriority) {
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
      // History-only truncation cannot omit a live descendant (captured via liveLineageIds) or tracked active child.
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
      child.segments = orderSegments(child.segments)
    }
  }
  children.sort((left, right) => compareSegments(left.segments[0]!, right.segments[0]!))
  return { children, activeTruncated }
}

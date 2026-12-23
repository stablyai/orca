import { extractString } from '../../../../shared/text/trimmed-string'
import { columnExists, tableExists } from '../../../opencode-usage/schema-helpers'
import type SyncDatabase from '../../../sqlite/sync-database'
import { asRecord } from '../../parsing/session-record-fields'
import {
  openOpenCodeDatabaseReadonly,
  readOpenCodeDatabase
} from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import {
  antigravityHomePathsForScanRoot,
  createAntigravityWorkspaceSelector,
  type AntigravityWorkspaceSelector
} from './session-scanner-antigravity-metadata'

export const SUMMARY_TABLE = 'conversation_summaries'
export const MAX_ID_LENGTH = 512
const MAX_PATH_LENGTH = 4096
const MAX_WORKSPACE_URIS_JSON_BYTES = 16_384
export const ID_QUERY_CHUNK = 200
const MAX_PARENT_HOPS = 32
const MAX_CACHED_ANCESTORS = 4_096

export type OpenedAntigravitySummaryDb = {
  db: SyncDatabase
  hasParent: boolean
  hasWorkspaceUris: boolean
  hasTitle: boolean
  ancestorCache: Map<string, string | null>
  /** Pre-normalized selector for this install's home/temp roots. */
  selectWorkspace: AntigravityWorkspaceSelector
  close: () => void
}

function hasSummarySchema(db: SyncDatabase): boolean {
  return tableExists(db, SUMMARY_TABLE) && columnExists(db, SUMMARY_TABLE, 'conversation_id')
}

/** Open a scan-scoped read-only handle once per database; returns `null` when the schema is absent. */
export function openAntigravitySummaryDb(dbPath: string): OpenedAntigravitySummaryDb | null {
  const db = openOpenCodeDatabaseReadonly(dbPath)
  try {
    if (!hasSummarySchema(db)) {
      db.close()
      return null
    }
    const hasWorkspaceUris = columnExists(db, SUMMARY_TABLE, 'workspace_uris')
    const hasTitle = columnExists(db, SUMMARY_TABLE, 'title')
    if (!hasWorkspaceUris && !hasTitle) {
      db.close()
      return null
    }
    const hasParent = columnExists(db, SUMMARY_TABLE, 'parent_conversation_id')
    return {
      db,
      hasParent,
      hasWorkspaceUris,
      hasTitle,
      ancestorCache: new Map(),
      selectWorkspace: createAntigravityWorkspaceSelector(antigravityHomePathsForScanRoot(dbPath)),
      close: () => {
        try {
          db.close()
        } catch {
          // Ignore close failures on teardown.
        }
      }
    }
  } catch (error) {
    try {
      db.close()
    } catch {
      // Preserve the setup failure if closing also fails.
    }
    throw error
  }
}

export function boundedConversationIds(conversationIds: readonly string[]): string[] {
  const requested = new Set<string>()
  for (const rawId of conversationIds) {
    const id = extractString(rawId)
    if (id && id.length <= MAX_ID_LENGTH) {
      requested.add(id)
    }
  }
  return [...requested]
}

/**
 * Look up workspaces by primary key (plus bounded ancestor hops) against an open read-only DB.
 * Uses `octet_length` in SQL so embedded NUL bytes cannot bypass field size bounds, and caches
 * resolved ancestors on the open handle so shared parents are read once across chunked batches.
 */
export function queryAntigravitySummaryWorkspaces(
  opened: Pick<
    OpenedAntigravitySummaryDb,
    'db' | 'hasParent' | 'hasWorkspaceUris' | 'ancestorCache' | 'selectWorkspace'
  >,
  conversationIds: readonly string[]
): [string, string][] | null {
  if (!opened.hasWorkspaceUris) {
    return null
  }
  const requested = new Set(boundedConversationIds(conversationIds))
  if (requested.size === 0) {
    return []
  }
  const { db, hasParent, ancestorCache } = opened
  const workspaceById = new Map<string, string>()
  const parentById = new Map<string, string>()
  const referencedParents = new Set<string>()
  const queried = new Set<string>()
  let frontier: string[] = []
  for (const id of requested) {
    if (ancestorCache.has(id)) {
      const cached = ancestorCache.get(id)
      if (cached) {
        workspaceById.set(id, cached)
      }
    } else {
      frontier.push(id)
    }
  }

  for (let hop = 0; hop <= MAX_PARENT_HOPS && frontier.length > 0; hop++) {
    for (const id of frontier) {
      queried.add(id)
    }
    const nextFrontier = new Set<string>()
    for (let start = 0; start < frontier.length; start += ID_QUERY_CHUNK) {
      const chunk = frontier.slice(start, start + ID_QUERY_CHUNK)
      const placeholders = chunk.map(() => '?').join(', ')
      const query = [
        'SELECT conversation_id,',
        `CASE WHEN typeof(workspace_uris) = 'text' AND octet_length(workspace_uris) <= ${MAX_WORKSPACE_URIS_JSON_BYTES} THEN workspace_uris ELSE NULL END AS workspace_uris,`,
        `CASE WHEN typeof(workspace_uris) NOT IN ('null', 'text') OR (typeof(workspace_uris) = 'text' AND octet_length(workspace_uris) > ${MAX_WORKSPACE_URIS_JSON_BYTES}) THEN 1 ELSE 0 END AS workspace_uris_invalid`,
        hasParent
          ? `, CASE WHEN typeof(parent_conversation_id) = 'text' AND octet_length(parent_conversation_id) <= ${MAX_ID_LENGTH} THEN parent_conversation_id ELSE NULL END AS parent_conversation_id`
          : '',
        `FROM ${SUMMARY_TABLE}`,
        `WHERE conversation_id IN (${placeholders})`
      ].join(' ')
      const statement = db.prepare(query)
      for (const row of statement.iterate(...chunk)) {
        const record = asRecord(row)
        const id = record ? extractString(record.conversation_id) : null
        if (!record || !id || id.length > MAX_ID_LENGTH) {
          continue
        }
        const parsed =
          record.workspace_uris_invalid === 1
            ? ({ kind: 'explicit-unresolved' } as const)
            : parseWorkspaceUrisColumn(record.workspace_uris, opened.selectWorkspace)
        if (parsed.kind === 'resolved' && parsed.path.length <= MAX_PATH_LENGTH) {
          workspaceById.set(id, parsed.path)
        } else if (parsed.kind === 'empty' && hasParent) {
          const parentId = extractString(record.parent_conversation_id)
          if (parentId && parentId.length <= MAX_ID_LENGTH && parentId !== id) {
            parentById.set(id, parentId)
            referencedParents.add(parentId)
            if (ancestorCache.has(parentId)) {
              queried.add(parentId)
              const cached = ancestorCache.get(parentId)
              if (cached) {
                workspaceById.set(parentId, cached)
              }
            } else if (!queried.has(parentId)) {
              nextFrontier.add(parentId)
            }
          }
        }
      }
    }
    frontier = [...nextFrontier]
  }

  const memo = new Map<string, string | null | undefined>()
  for (const parentId of referencedParents) {
    if (ancestorCache.size >= MAX_CACHED_ANCESTORS) {
      break
    }
    if (!queried.has(parentId)) {
      continue
    }
    const resolved =
      workspaceById.get(parentId) ??
      (parentById.has(parentId)
        ? resolveParentWorkspace(parentId, workspaceById, parentById, queried, memo)
        : null)
    if (resolved !== undefined) {
      ancestorCache.set(parentId, resolved)
    }
  }

  const entries: [string, string][] = []
  for (const id of requested) {
    const direct = workspaceById.get(id)
    if (direct) {
      entries.push([id, direct])
      continue
    }
    if (!parentById.has(id)) {
      continue
    }
    const inherited = resolveParentWorkspace(id, workspaceById, parentById, queried, memo)
    if (inherited) {
      entries.push([id, inherited])
    }
  }
  return entries
}

/** One-shot primary-key lookup. Returns `null` when the expected schema is absent. */
export function readAntigravitySummaryWorkspacesByIds(
  dbPath: string,
  conversationIds: readonly string[]
): [string, string][] | null {
  if (conversationIds.length === 0) {
    return []
  }
  return readOpenCodeDatabase({
    dbPath,
    read: (db) => {
      if (!hasSummarySchema(db) || !columnExists(db, SUMMARY_TABLE, 'workspace_uris')) {
        return null
      }
      const hasParent = columnExists(db, SUMMARY_TABLE, 'parent_conversation_id')
      return queryAntigravitySummaryWorkspaces(
        {
          db,
          hasParent,
          hasWorkspaceUris: true,
          ancestorCache: new Map(),
          selectWorkspace: createAntigravityWorkspaceSelector(
            antigravityHomePathsForScanRoot(dbPath)
          )
        },
        conversationIds
      )
    }
  })
}

type ParsedWorkspaceUris =
  | { kind: 'empty' }
  | { kind: 'resolved'; path: string }
  | { kind: 'explicit-unresolved' }

function parseWorkspaceUrisColumn(
  raw: unknown,
  selectWorkspace: AntigravityWorkspaceSelector
): ParsedWorkspaceUris {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { kind: 'empty' }
  }
  if (Buffer.byteLength(raw) > MAX_WORKSPACE_URIS_JSON_BYTES) {
    return { kind: 'explicit-unresolved' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { kind: 'explicit-unresolved' }
  }
  if (Array.isArray(parsed) && parsed.length === 0) {
    return { kind: 'empty' }
  }
  const uriPath = selectWorkspace(parsed)
  return uriPath ? { kind: 'resolved', path: uriPath } : { kind: 'explicit-unresolved' }
}

function resolveParentWorkspace(
  startId: string,
  workspaceById: Map<string, string>,
  parentById: Map<string, string>,
  queried: ReadonlySet<string>,
  memo: Map<string, string | null | undefined>
): string | null | undefined {
  const path: string[] = []
  const visited = new Set<string>()
  let current: string | undefined = startId
  let result: string | null | undefined = null
  while (current && !visited.has(current)) {
    if (memo.has(current)) {
      result = memo.get(current)
      break
    }
    const workspace = workspaceById.get(current)
    if (workspace) {
      result = workspace
      break
    }
    if (!queried.has(current)) {
      // Hop cutoff left this ancestor unqueried; keep it unknown so a later direct lookup is not hidden.
      result = undefined
      break
    }
    visited.add(current)
    path.push(current)
    current = parentById.get(current)
  }
  for (const id of path) {
    memo.set(id, result)
  }
  return result
}

import type Database from '../../sqlite/sync-database'
import type { AgentSessionEditedFile } from '../../../shared/agent-session/lifecycle/records/agent-session-edited-files'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  extractJournalEditedFiles,
  JOURNAL_EDIT_TOOL_NAMES
} from '../../../shared/native-chat/tools/native-chat-session-edited-files'
import type { JournalSqlScope } from './journal-sql-scope'

type CachedEditedFiles = {
  version: string
  files: AgentSessionEditedFile[]
}

const CACHE_LIMIT = 512
const cacheByDb = new WeakMap<Database.Database, Map<string, CachedEditedFiles>>()

const SHELL_PATCH_TOOLS = new Set(['exec', 'shell', 'local_shell', 'exec_command', 'shell_command'])
const DIRECT_EDIT_TOOLS = JOURNAL_EDIT_TOOL_NAMES.filter((name) => !SHELL_PATCH_TOOLS.has(name))
const DIRECT_EDIT_TOOL_SQL = DIRECT_EDIT_TOOLS.map((name) => `'${name}'`).join(',')
const SHELL_PATCH_TOOL_SQL = [...SHELL_PATCH_TOOLS].map((name) => `'${name}'`).join(',')

function getDbCache(db: Database.Database): Map<string, CachedEditedFiles> {
  let cache = cacheByDb.get(db)
  if (!cache) {
    cache = new Map()
    cacheByDb.set(db, cache)
  }
  return cache
}

function rememberCached(
  cache: Map<string, CachedEditedFiles>,
  key: string,
  entry: CachedEditedFiles
): void {
  if (cache.has(key)) {
    cache.delete(key)
  } else if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) {
      cache.delete(oldest)
    }
  }
  cache.set(key, entry)
}

/**
 * Read all landed edited files for one journal `(sessionId, epoch)`.
 *
 * Uses `journal_items_kind` for a cheap version check so streaming prose never rescans tool rows,
 * and filters out read-only tools and ordinary shell commands inside SQLite before JS JSON parsing.
 */
export function readJournalSqlEditedFiles(scope: JournalSqlScope): AgentSessionEditedFile[] {
  const versionRow = scope.db
    .prepare(
      `SELECT COUNT(*) AS cnt, MAX(sequence) AS max_seq, MAX(revision) AS max_rev
       FROM journal_items INDEXED BY journal_items_kind
       WHERE session_id=? AND epoch=? AND hidden=0 AND kind IN ('diff','tool-call')`
    )
    .get(...scope.prefix)
  const count = Number(versionRow?.cnt ?? 0)
  if (count === 0) {
    return []
  }
  const version = `${count}:${String(versionRow?.max_seq ?? 0)}:${String(versionRow?.max_rev ?? 0)}`
  const cacheKey = `${scope.sessionId}\0${scope.epoch}`
  const cache = getDbCache(scope.db)
  const cached = cache.get(cacheKey)
  if (cached && cached.version === version) {
    return cached.files
  }

  const uncompletedRows = scope.db
    .prepare(
      `SELECT json_extract(payload_json,'$.body.callId') AS call_id
       FROM journal_items INDEXED BY journal_items_kind
       WHERE session_id=? AND epoch=? AND hidden=0
         AND kind='tool-call' AND COALESCE(lifecycle_state,'')!='completed'`
    )
    .all(...scope.prefix)
  const uncompletedCallIds = new Set<string>()
  for (const row of uncompletedRows) {
    if (typeof row.call_id === 'string' && row.call_id.length > 0) {
      uncompletedCallIds.add(row.call_id)
    }
  }

  const candidateRows = scope.db
    .prepare(
      `SELECT payload_json
       FROM journal_items INDEXED BY journal_items_kind
       WHERE session_id=? AND epoch=? AND hidden=0
         AND (
           kind='diff'
           OR (
             kind='tool-call'
             AND lifecycle_state='completed'
             AND (
               json_extract(payload_json,'$.body.name') IN (${DIRECT_EDIT_TOOL_SQL})
               OR (
                 json_extract(payload_json,'$.body.name') IN (${SHELL_PATCH_TOOL_SQL})
                 AND instr(payload_json,'Begin Patch') > 0
               )
             )
           )
         )
       ORDER BY ordinal ASC`
    )
    .all(...scope.prefix)

  const items: AgentJournalRenderItem[] = []
  for (const row of candidateRows) {
    try {
      const parsed = scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
      if (parsed && typeof parsed.itemId === 'string' && parsed.body) {
        items.push(parsed)
      }
    } catch {
      // Ignore malformed individual rows so status projection stays resilient.
    }
  }

  const files = extractJournalEditedFiles(items, uncompletedCallIds)
  rememberCached(cache, cacheKey, { version, files })
  return files
}

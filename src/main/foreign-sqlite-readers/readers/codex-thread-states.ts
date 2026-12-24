import SyncDatabase from '../../sqlite/sync-database'
import {
  findCodexStateDbPaths,
  resolveCodexSqliteHome
} from '../../codex/history/index/codex-state-db'
import {
  codexThreadStatesUnreadable,
  type CodexAppThreadRow,
  type CodexThreadStatesQuery,
  type CodexThreadStatesRead
} from '../codex-thread-states-result'

const OPEN_TIMEOUT_MS = 250
const ID_CHUNK = 500
const APP_THREAD_COLUMNS = ['cwd', 'title', 'name', 'updated_at_ms', 'is_pinned']
// `vscode` is the Codex app and IDE extension, `cli` the interactive TUI; `exec` and subagents never show.
const APP_THREAD_SOURCES = "('vscode', 'cli')"

/** Open only in a worker. `source = 'exec'` marks `codex exec` and SDK runs; Codex's own app never uses it. */
export function readCodexThreadStates(query: CodexThreadStatesQuery): CodexThreadStatesRead {
  const dbPaths = findCodexStateDbPaths(
    resolveCodexSqliteHome(query.codexHome, query.sqliteHomeEnv)
  )
  // After a CLI downgrade an older database may be the active one; unknown beats a stale answer.
  if (dbPaths.length !== 1) {
    return codexThreadStatesUnreadable()
  }
  const db = new SyncDatabase(dbPaths[0].path, {
    readonly: true,
    fileMustExist: true,
    timeout: OPEN_TIMEOUT_MS
  })
  try {
    const columns = new Set(
      db
        .prepare("SELECT name FROM pragma_table_info('threads')")
        .all()
        .map((row) => row.name)
    )
    if (!columns.has('id') || !columns.has('source') || !columns.has('archived')) {
      return codexThreadStatesUnreadable()
    }
    const automation: [string, boolean][] = []
    for (let start = 0; start < query.threadIds.length; start += ID_CHUNK) {
      const chunk = query.threadIds.slice(start, start + ID_CHUNK)
      const rows = db
        .prepare(`SELECT id, source FROM threads WHERE id IN (${chunk.map(() => '?').join(',')})`)
        .all(...chunk)
      for (const row of rows) {
        if (typeof row.id === 'string') {
          automation.push([row.id, row.source === 'exec'])
        }
      }
    }
    const archived = db
      .prepare('SELECT id FROM threads WHERE archived != 0')
      .all()
      .flatMap((row) => (typeof row.id === 'string' ? [row.id] : []))
    return {
      ok: true,
      dbPath: dbPaths[0].path,
      automation,
      archived,
      ...(query.appThreads ? { appThreads: readCodexAppThreads(db, columns) } : {})
    }
  } finally {
    db.close()
  }
}

function readCodexAppThreads(db: SyncDatabase, columns: ReadonlySet<unknown>): CodexAppThreadRow[] {
  if (!APP_THREAD_COLUMNS.every((column) => columns.has(column))) {
    return []
  }
  // Databases from before Codex added thread_source have no subagent marker there.
  const notSubagent = columns.has('thread_source')
    ? "AND (thread_source IS NULL OR thread_source != 'subagent')"
    : ''
  const rows = db
    .prepare(
      `SELECT id, cwd, title, name, updated_at_ms, is_pinned FROM threads
       WHERE archived = 0 AND source IN ${APP_THREAD_SOURCES} ${notSubagent}`
    )
    .all()
  return rows.flatMap((row) =>
    typeof row.id === 'string' && typeof row.cwd === 'string'
      ? [
          {
            id: row.id,
            cwd: row.cwd,
            title: threadTitle(row.name, row.title),
            updatedAtMs: typeof row.updated_at_ms === 'number' ? row.updated_at_ms : 0,
            pinned: row.is_pinned === 1
          }
        ]
      : []
  )
}

function threadTitle(name: unknown, title: unknown): string {
  for (const value of [name, title]) {
    const line = typeof value === 'string' ? value.trim().split(/\r?\n/)[0]?.trim() : ''
    if (line) {
      return line
    }
  }
  return 'Untitled'
}

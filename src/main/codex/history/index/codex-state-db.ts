import {
  isCodexThreadMetadata,
  codexThreadMetadataProjection,
  type CodexThreadMetadata
} from './codex-thread-metadata'
import { lstatSync, readdirSync, readlinkSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { stripWin32LongPathPrefix } from '../../../../shared/file-access/windows-path-access'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { isSqliteSharePath } from '../../../foreign-sqlite-readers/foreign-sqlite-presence'
import SyncDatabase from '../../../sqlite/sync-database'
import { parseWslUncPath, toWindowsWslPath } from '../../../../shared/file-access/wsl-paths'
import { readAgentStateFileSync } from '../../configuration/agent-state-file-reader'
import { readCodexConfiguredSqliteHome } from '../../configuration/toml/config-toml-shared-sqlite-home'

// Synchronous by design: only the foreign SQLite reader worker calls in (codex-state-db-off-main).

const STATE_DB_FILE_PATTERN = /^state_(\d+)\.sqlite$/
const INDEXED_THREADS_QUERY_CHUNK_SIZE = 500

export type CodexStateDbIndexedThreadsResult =
  | { kind: 'ok'; indexedIds: string[]; metadata?: CodexThreadMetadata[] }
  | { kind: 'backfill-incomplete'; status: string }
  | { kind: 'missing' }
  | { kind: 'unreadable'; error: string }

export type CodexStateDbBackfillStatus =
  | { kind: 'complete'; stateDbPath: string }
  | { kind: 'incomplete'; stateDbPath: string; status: string }
  | { kind: 'missing' }
  | { kind: 'not-tracked'; stateDbPath: string }
  | { kind: 'unreadable'; stateDbPath: string; error: string }

function findCodexStateDbPaths(codexHomePath: string): { version: number; path: string }[] {
  let entries: string[]
  try {
    entries = readdirSync(codexHomePath)
  } catch {
    return []
  }
  const found: { version: number; path: string }[] = []
  for (const name of entries) {
    const match = STATE_DB_FILE_PATTERN.exec(name)
    if (match) {
      found.push({ version: Number(match[1]), path: join(codexHomePath, name) })
    }
  }
  return found
}

function findNewestCodexStateDbPath(codexHomePath: string): string | null {
  let newest: { version: number; path: string } | null = null
  for (const entry of findCodexStateDbPaths(codexHomePath)) {
    if (!newest || entry.version > newest.version) {
      newest = entry
    }
  }
  return newest ? newest.path : null
}

// Codex's own order: the home's config, then CODEX_SQLITE_HOME, then the home itself. A shared
// account home keeps its databases in the history store.
export function resolveCodexSqliteHome(
  codexHomePath: string,
  sqliteHomeEnv: string | null,
  forHistory = false
): string {
  let config = ''
  try {
    config = readAgentStateFileSync(join(codexHomePath, 'config.toml'))
  } catch {
    // No readable config: Codex uses its defaults too.
  }
  const profile = readCodexConfiguredSqliteHome(config)
  if (forHistory && profile && !isAbsolute(profile)) {
    return resolve(codexHomePath, profile)
  }
  const configured = profile ?? sqliteHomeEnv?.trim()
  if (!configured) {
    return codexHomePath
  }
  const wslHome = parseWslUncPath(codexHomePath)
  return wslHome && configured.startsWith('/')
    ? toWindowsWslPath(configured, wslHome.distro)
    : configured
}

// No default: the worker's env is a spawn-time copy, so main's live value is always passed in.
export function readCodexStateDbBackfillStatus(
  codexHomePath: string,
  sqliteHomeEnv: string | null
): CodexStateDbBackfillStatus {
  const stateDbPath = findNewestCodexStateDbPath(
    resolveCodexSqliteHome(codexHomePath, sqliteHomeEnv)
  )
  if (!stateDbPath) {
    return { kind: 'missing' }
  }
  let db: SyncDatabase | null = null
  try {
    db = new SyncDatabase(stateDbPath, { foreignReadOnly: true, fileMustExist: true, timeout: 250 })
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'backfill_state'")
      .get()
    if (!table) {
      return { kind: 'not-tracked', stateDbPath }
    }
    const row = db.prepare('SELECT status FROM backfill_state WHERE id = 1').get() as
      | { status?: unknown }
      | undefined
    if (!row || typeof row.status !== 'string') {
      return { kind: 'not-tracked', stateDbPath }
    }
    return row.status === 'complete'
      ? { kind: 'complete', stateDbPath }
      : { kind: 'incomplete', stateDbPath, status: row.status }
  } catch (error) {
    return {
      kind: 'unreadable',
      stateDbPath,
      error: error instanceof Error ? error.message : String(error)
    }
  } finally {
    try {
      db?.close()
    } catch {
      // A close failure cannot change the read-only result already collected.
    }
  }
}

function countCodexSessionFilesUpTo(sessionsRoot: string, limit: number): number {
  let count = 0
  const pendingDirectories = [sessionsRoot]
  while (pendingDirectories.length > 0 && count < limit) {
    const directory = pendingDirectories.pop() as string
    let entries
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        pendingDirectories.push(join(directory, entry.name))
      } else if (
        entry.isFile() &&
        (entry.name.endsWith('.jsonl') || entry.name.endsWith('.jsonl.zst'))
      ) {
        count += 1
        if (count >= limit) {
          break
        }
      }
    }
  }
  return count
}

const BACKFILL_PENDING_MIN_SESSION_FILES = 100

export type CodexStateDbBackfillPendingState = 'pending' | 'not-pending' | 'unreadable'

export function codexStateDbBackfillPendingStateFromStatus(
  codexHomePath: string,
  status: CodexStateDbBackfillStatus
): CodexStateDbBackfillPendingState {
  if (status.kind === 'incomplete') {
    return 'pending'
  }
  if (status.kind === 'unreadable') {
    return 'unreadable'
  }
  if (status.kind !== 'missing' && status.kind !== 'not-tracked') {
    return 'not-pending'
  }
  return countCodexSessionFilesUpTo(
    join(codexHomePath, 'sessions'),
    BACKFILL_PENDING_MIN_SESSION_FILES
  ) >= BACKFILL_PENDING_MIN_SESSION_FILES
    ? 'pending'
    : 'not-pending'
}

/** Worker only: checks backfill_state and returns which candidate threadIds are already in threads. */
export function readCodexStateDbIndexedThreads(
  codexHomePath: string,
  sqliteHomeEnv: string | null,
  threadIds: readonly string[],
  includeMetadata = false
): CodexStateDbIndexedThreadsResult {
  if (includeMetadata && !localHistoryPath(join(codexHomePath, 'config.toml'))) {
    return { kind: 'missing' }
  }
  const sqliteHome = resolveCodexSqliteHome(codexHomePath, sqliteHomeEnv, includeMetadata)
  // A relative environment override belongs to the CLI's working directory, unknown to the scanner.
  if (includeMetadata && (!isAbsolute(sqliteHome) || !localHistoryPath(sqliteHome))) {
    return { kind: 'missing' }
  }
  const stateDbPaths = findCodexStateDbPaths(sqliteHome)
  if (stateDbPaths.length === 0) {
    return { kind: 'missing' }
  }
  if (stateDbPaths.length > 1) {
    // After a CLI downgrade, an older schema DB may be active alongside a newer one; heal via CLI instead of false-skipping.
    return {
      kind: 'unreadable',
      error: 'Multiple Codex state databases present; cannot determine active schema version'
    }
  }
  const stateDbPath = stateDbPaths[0].path
  if (includeMetadata && !localHistoryPath(stateDbPath)) {
    return { kind: 'missing' }
  }
  let db: SyncDatabase | null = null
  try {
    db = new SyncDatabase(stateDbPath, { foreignReadOnly: true, fileMustExist: true, timeout: 250 })
    const backfillTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'backfill_state'")
      .get()
    if (backfillTable) {
      const row = db.prepare('SELECT status FROM backfill_state WHERE id = 1').get() as
        | { status?: unknown }
        | undefined
      if (row && typeof row.status === 'string' && row.status !== 'complete') {
        return { kind: 'backfill-incomplete', status: row.status }
      }
    }
    if (threadIds.length === 0) {
      return { kind: 'ok', indexedIds: [] }
    }
    const threadsTable = "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'threads'"
    const columns = db
      .prepare(
        includeMetadata
          ? `SELECT name FROM pragma_table_info('threads') WHERE EXISTS (${threadsTable})`
          : threadsTable
      )
      .all()
    if (columns.length === 0) {
      return { kind: 'ok', indexedIds: [] }
    }
    const indexedIds: string[] = []
    const projection = includeMetadata ? codexThreadMetadataProjection(columns) : null
    const metadata: CodexThreadMetadata[] = []
    for (let offset = 0; offset < threadIds.length; offset += INDEXED_THREADS_QUERY_CHUNK_SIZE) {
      const chunk = threadIds.slice(offset, offset + INDEXED_THREADS_QUERY_CHUNK_SIZE)
      const placeholders = chunk.map(() => '?').join(',')
      const rows = db
        .prepare(`SELECT ${projection ?? 'id'} FROM threads WHERE id IN (${placeholders})`)
        .all(...chunk)
      for (const row of rows) {
        if (typeof row === 'object' && row !== null && 'id' in row && typeof row.id === 'string') {
          indexedIds.push(row.id.toLowerCase())
          if (projection && isCodexThreadMetadata(row)) {
            metadata.push(row)
          }
        }
      }
    }
    return { kind: 'ok', indexedIds, ...(projection ? { metadata } : {}) }
  } catch (error) {
    return {
      kind: 'unreadable',
      error: error instanceof Error ? error.message : String(error)
    }
  } finally {
    try {
      db?.close()
    } catch {
      // A close failure cannot change the read-only result already collected.
    }
  }
}

// A local drive can link to a sleeping WSL distro. Check parents before following each link.
function localHistoryPath(path: string, depth = 0): boolean {
  if (process.platform !== 'win32') {
    return true
  }
  if (depth >= 8 || isSqliteSharePath(stripWin32LongPathPrefix(path))) {
    return false
  }
  const parent = dirname(path)
  if (parent === path) {
    return true
  }
  if (!localHistoryPath(parent, depth)) {
    return false
  }
  try {
    return (
      !lstatSync(path).isSymbolicLink() ||
      localHistoryPath(resolve(parent, readlinkSync(path)), depth + 1)
    )
  } catch (error) {
    return isDefinitiveAbsence(error)
  }
}

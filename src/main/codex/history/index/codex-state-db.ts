import { readdirSync } from 'node:fs'
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, normalize, parse, resolve } from 'node:path'
import SyncDatabase from '../../../sqlite/sync-database'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import {
  isWslUncPath,
  parseWslUncPath,
  toWindowsWslPath
} from '../../../../shared/file-access/wsl-paths'
import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { isDescendantOrEqual } from '../../../filesystem/local-file-io/filesystem-path-containment'
import {
  MAX_AGENT_STATE_FILE_BYTES,
  readAgentStateFileSync
} from '../../configuration/agent-state-file-reader'
import { readCodexConfiguredSqliteHome } from '../../configuration/toml/config-toml-shared-sqlite-home'

const STATE_DB_FILE_PATTERN = /^state_(\d+)\.sqlite$/

/** Windows rooted paths and device namespaces do not attest a native filesystem path. */
export function isNativeCodexHistoryPath(path: string): boolean {
  if (!isAbsolute(path) || isWslUncPath(path)) {
    return false
  }
  if (process.platform !== 'win32') {
    return true
  }
  const device = /^[\\/]{2}([?.])[\\/]/.exec(path)
  // Codex canonicalizes its home to an extended drive path on Windows.
  return device
    ? device[1] === '?' && /^[a-z]:[\\/]/i.test(path.slice(device[0].length))
    : isWindowsAbsolutePathLike(path)
}

export type CodexStateDbBackfillStatus =
  | { kind: 'complete'; stateDbPath: string }
  | { kind: 'incomplete'; stateDbPath: string; status: string }
  | { kind: 'missing' }
  | { kind: 'not-tracked'; stateDbPath: string }
  | { kind: 'unreadable'; stateDbPath: string; error: string }

export function findNewestCodexStateDbPath(codexHomePath: string): string | null {
  try {
    return newestCodexStateDbPath(codexHomePath, readdirSync(codexHomePath))
  } catch {
    return null
  }
}

function newestCodexStateDbPath(codexHomePath: string, entries: string[]): string | null {
  let newest: { version: number; name: string } | null = null
  for (const name of entries) {
    const match = STATE_DB_FILE_PATTERN.exec(name)
    if (!match) {
      continue
    }
    const version = Number(match[1])
    if (!newest || version > newest.version) {
      newest = { version, name }
    }
  }
  return newest ? join(codexHomePath, newest.name) : null
}

// Codex's own order: the home's config, then CODEX_SQLITE_HOME, then the home itself. A shared
// account home keeps its databases in the history store.
function resolveCodexSqliteHome(codexHomePath: string): string {
  let config = ''
  try {
    config = readAgentStateFileSync(join(codexHomePath, 'config.toml'))
  } catch {
    // No readable config: Codex uses its defaults too.
  }
  return codexSqliteHomeFromConfig(codexHomePath, config, process.env)
}

function codexSqliteHomeFromConfig(
  codexHomePath: string,
  config: string,
  env: NodeJS.ProcessEnv
): string {
  const configured = readCodexConfiguredSqliteHome(config) ?? env.CODEX_SQLITE_HOME?.trim()
  if (!configured) {
    return codexHomePath
  }
  const wslHome = parseWslUncPath(codexHomePath)
  return wslHome && configured.startsWith('/')
    ? toWindowsWslPath(configured, wslHome.distro)
    : configured
}

export function readCodexStateDbBackfillStatus(codexHomePath: string): CodexStateDbBackfillStatus {
  const stateDbPath = findNewestCodexStateDbPath(resolveCodexSqliteHome(codexHomePath))
  if (!stateDbPath) {
    return { kind: 'missing' }
  }
  let db: SyncDatabase | null = null
  try {
    db = new SyncDatabase(stateDbPath, { readonly: true, fileMustExist: true })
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

/** A continuation can keep its logical ID while moving to a differently named rollout. */
export async function readIndexedCodexThreadRolloutPath(
  codexHomePath: string,
  threadId: string,
  launchEnv: NodeJS.ProcessEnv,
  workspaceCwd?: string,
  signal?: AbortSignal
): Promise<string | null> {
  const config = await readNodeFileWithinLimit(
    join(codexHomePath, 'config.toml'),
    MAX_AGENT_STATE_FILE_BYTES,
    { regularFileOnly: true, signal }
  ).then(
    ({ buffer }) => buffer.toString('utf8'),
    () => ''
  )
  signal?.throwIfAborted()
  const configured = readCodexConfiguredSqliteHome(config)
  const setting = configured ?? launchEnv.CODEX_SQLITE_HOME?.trim()
  const sqliteHome = setting
    ? resolveNativeSqliteHome(setting, configured ? codexHomePath : workspaceCwd)
    : codexHomePath
  if (!sqliteHome || !isNativeCodexHistoryPath(sqliteHome)) {
    return null
  }
  const stateDbPath = newestCodexStateDbPath(sqliteHome, await readdir(sqliteHome))
  if (!stateDbPath) {
    return null
  }
  const [dbPath, scratchRoot, accountRoot, indexRoot] = await Promise.all([
    realpath(stateDbPath),
    realpath(tmpdir()),
    realpath(codexHomePath),
    realpath(sqliteHome)
  ])
  if (
    !isNativeCodexHistoryPath(dbPath) ||
    !isNativeCodexHistoryPath(scratchRoot) ||
    [accountRoot, indexRoot, dirname(dbPath)].some((root) => isDescendantOrEqual(scratchRoot, root))
  ) {
    return null
  }
  signal?.throwIfAborted()
  const { readCodexThreadRollout } =
    await import('../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn')
  signal?.throwIfAborted()
  const snapshotRoot = await mkdtemp(join(scratchRoot, 'orca-codex-index-'))
  try {
    const path = await readCodexThreadRollout(
      { dbPath, snapshotPath: join(snapshotRoot, 'state.sqlite'), threadId },
      signal
    )
    signal?.throwIfAborted()
    return path
  } finally {
    await rm(snapshotRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }
}

function resolveNativeSqliteHome(setting: string, base?: string): string | null {
  if (setting === '~') {
    return homedir()
  }
  if (setting.startsWith('~/') || (process.platform === 'win32' && setting.startsWith('~\\'))) {
    return join(homedir(), setting.slice(2))
  }
  if (isAbsolute(setting)) {
    return isNativeCodexHistoryPath(setting) ? normalize(setting) : null
  }
  return base && isNativeCodexHistoryPath(base) && !parse(setting).root
    ? resolve(base, setting)
    : null
}

export function countCodexSessionFilesUpTo(sessionsRoot: string, limit: number): number {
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

export const BACKFILL_PENDING_MIN_SESSION_FILES = 100

export type CodexStateDbBackfillPendingState = 'pending' | 'not-pending' | 'unreadable'

export function readCodexStateDbBackfillPendingState(
  codexHomePath: string
): CodexStateDbBackfillPendingState {
  const status = readCodexStateDbBackfillStatus(codexHomePath)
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

export function isCodexStateDbBackfillPending(codexHomePath: string): boolean {
  return readCodexStateDbBackfillPendingState(codexHomePath) === 'pending'
}

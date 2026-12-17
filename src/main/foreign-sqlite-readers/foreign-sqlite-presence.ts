import { codexStatePaths } from './codex-state-paths'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { CursorDesktopProfileReadResult } from './cursor-profile-result'
import type { BinderSessionRow, OpenCodeSessionCursor } from './opencode-binder-sessions-result'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { readCodexConfiguredSqliteHome } from '../codex/configuration/toml/config-toml-shared-sqlite-home'

// Keep UNC (including WSL 9P) behind the worker's deadline and distro admission.
function isShare(path: string): boolean {
  return /^[\\/]{2}/.test(path)
}

function isMissingPath(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

async function absent(path: string): Promise<boolean> {
  try {
    await stat(path)
    return false
  } catch (error) {
    return isMissingPath(error)
  }
}

async function sqliteCompanionsAbsent(path: string): Promise<boolean> {
  return (await absent(`${path}-wal`)) && (await absent(`${path}-journal`)) && absent(`${path}-shm`)
}

export async function sqliteDatabaseAbsent(path: string): Promise<boolean> {
  return !isShare(path) && (await absent(path)) && sqliteCompanionsAbsent(path)
}

async function codexDatabaseDirectory(home: string, sqliteHomeEnv: string | null) {
  if (isShare(home)) {
    return null
  }
  let configured: string | null = null
  try {
    // Leave large configs and uncertain reads to the worker.
    const config = await readNodeFileWithinLimit(join(home, 'config.toml'), 64 * 1024, {
      regularFileOnly: true
    })
    configured = readCodexConfiguredSqliteHome(config.buffer.toString('utf8'))
  } catch (error) {
    if (!isMissingPath(error)) {
      return null
    }
  }
  const directory = configured || sqliteHomeEnv?.trim() || home
  return isShare(directory) ? null : directory
}

export async function codexGoalsAbsent(
  home: string,
  sqliteHomeEnv: string | null
): Promise<boolean> {
  const directory = await codexDatabaseDirectory(home, sqliteHomeEnv)
  return directory !== null && sqliteDatabaseAbsent(join(directory, 'goals_1.sqlite'))
}

export async function codexStateAbsent(
  {
    codexHomePath,
    sqliteHomeEnv,
    countSessions
  }: {
    codexHomePath: string
    sqliteHomeEnv: string | null
    countSessions?: boolean
  },
  found?: (paths: ReturnType<typeof codexStatePaths>) => void
): Promise<boolean> {
  const directory = await codexDatabaseDirectory(codexHomePath, sqliteHomeEnv)
  if (directory === null) {
    return false
  }
  try {
    const entries = await readdir(directory)
    const paths = codexStatePaths(directory, entries)
    if (paths.length) {
      found?.(paths)
      return false
    }
    if (entries.some((name) => /^state_\d+\.sqlite(?:-wal|-journal|-shm)?$/i.test(name))) {
      return false
    }
  } catch (error) {
    if (!isMissingPath(error)) {
      return false
    }
  }
  // Even without an index, a large sessions tree can require backfill. Only the worker counts it.
  return !countSessions || absent(join(codexHomePath, 'sessions'))
}

const lastCursorProfileByPath = new Map<
  string,
  {
    stamp: string
    result: Extract<CursorDesktopProfileReadResult, { status: 'ok' }>
  }
>()
const lastEmptyOpenCodeBinderStampByPath = new Map<string, string>()
// A write landing in the same coarse mtime tick as the stat (WAL reset rewriting in
// place at the same size, journal-mode page overwrites, FAT's 2s resolution, or
// ino === 0 platforms) can leave an identical stamp, so a stamp is only trusted once
// every file has been quiet for longer than the coarsest timestamp granularity.
const STAMP_SETTLE_MS = 3_000

type StatStamp = { token: string; newestMs: number } | 'missing' | null
type SqliteTripletStamp =
  | { missing: true }
  | { missing: false; token: string | null; settled: boolean }

async function statStamp(path: string): Promise<StatStamp> {
  try {
    const info = await stat(path)
    return {
      token: `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`,
      newestMs: Math.max(info.mtimeMs, info.ctimeMs)
    }
  } catch (error) {
    if (isMissingPath(error)) {
      return 'missing'
    }
    return null
  }
}

async function readSqliteTripletStamp(dbPath: string): Promise<SqliteTripletStamp> {
  if (isShare(dbPath)) {
    return { missing: false, token: null, settled: false }
  }
  const settledBeforeMs = Date.now() - STAMP_SETTLE_MS
  const dbStamp = await statStamp(dbPath)
  if (dbStamp === 'missing') {
    return (await sqliteCompanionsAbsent(dbPath))
      ? { missing: true }
      : { missing: false, token: null, settled: false }
  }
  if (dbStamp === null) {
    return { missing: false, token: null, settled: false }
  }
  const walStamp = await statStamp(`${dbPath}-wal`)
  const journalStamp = await statStamp(`${dbPath}-journal`)
  if (walStamp === null || journalStamp === null) {
    return { missing: false, token: null, settled: false }
  }
  const stamps = [dbStamp, walStamp, journalStamp]
  const tokens = stamps.map((entry) => (entry === 'missing' ? 'missing' : entry.token))
  return {
    missing: false,
    token: tokens.join('|'),
    settled: stamps.every((entry) => entry === 'missing' || entry.newestMs < settledBeforeMs)
  }
}

export async function probeCursorProfile(dbPath: string) {
  const triplet = await readSqliteTripletStamp(dbPath)
  const cached = lastCursorProfileByPath.get(dbPath)
  if (!triplet.missing && cached && cached.stamp === triplet.token) {
    return { value: cached.result }
  }
  lastCursorProfileByPath.delete(dbPath)
  if (triplet.missing) {
    return { value: { status: 'missing' } as const }
  }
  const stamp = triplet.token
  if (stamp !== null && triplet.settled) {
    return {
      cache(result: CursorDesktopProfileReadResult) {
        if (result.status === 'ok') {
          lastCursorProfileByPath.set(dbPath, { stamp, result })
        }
      }
    }
  }
  return undefined
}

export async function probeOpenCodeBinderSessions(dbPath: string, cursor: OpenCodeSessionCursor) {
  const triplet = await readSqliteTripletStamp(dbPath)
  if (triplet.missing) {
    lastEmptyOpenCodeBinderStampByPath.delete(dbPath)
    return { value: [] }
  }
  const stamp = triplet.token !== null ? `${triplet.token}|${cursor.ms}|${cursor.id}` : null
  if (stamp !== null && lastEmptyOpenCodeBinderStampByPath.get(dbPath) === stamp) {
    return { value: [] }
  }
  lastEmptyOpenCodeBinderStampByPath.delete(dbPath)
  if (stamp !== null && triplet.settled) {
    return {
      cache(rows: BinderSessionRow[]) {
        if (!rows.length) {
          lastEmptyOpenCodeBinderStampByPath.set(dbPath, stamp)
        }
      }
    }
  }
  return undefined
}

export function codexStateProbe<T extends Parameters<typeof codexStateAbsent>[0]>(request: T) {
  const result: { stateDbPaths?: ReturnType<typeof codexStatePaths> } = {}
  return {
    // A queued read must discover upgrades after the preceding worker request finishes.
    request: (busy: boolean) => (busy ? request : { ...request, ...result }),
    absent: () =>
      codexStateAbsent(request, (paths) => {
        result.stateDbPaths = paths
      })
  }
}

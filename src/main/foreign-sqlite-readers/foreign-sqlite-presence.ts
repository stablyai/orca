import type { Stats } from 'node:fs'
import { lstat, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { CursorDesktopProfileReadResult } from './cursor-profile-result'
import type { HermesSubagentsQuery, HermesSubagentsReadResult } from './hermes-subagents-result'
import type { BinderSessionRow, OpenCodeSessionCursor } from './opencode-binder-sessions-result'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { readCodexConfiguredSqliteHome } from '../codex/configuration/toml/config-toml-shared-sqlite-home'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'

// Keep UNC (including WSL 9P) behind the worker's deadline and distro admission.
function isShare(path: string): boolean {
  return /^[\\/]{2}/.test(path)
}

async function absent(path: string): Promise<boolean> {
  try {
    await stat(path)
    return false
  } catch (error) {
    return isDefinitiveAbsence(error)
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
  let stamp: string | null = 'missing'
  let configured: string | null = null
  try {
    // Leave large configs and uncertain reads to the worker.
    const settledBefore = Date.now() - STAMP_SETTLE_MS
    const config = await readNodeFileWithinLimit(join(home, 'config.toml'), 64 * 1024, {
      regularFileOnly: true
    })
    stamp =
      Math.max(config.stats.mtimeMs, config.stats.ctimeMs) < settledBefore
        ? stampToken(config.stats)
        : null
    configured = readCodexConfiguredSqliteHome(config.buffer.toString('utf8'))
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return null
    }
  }
  const directory = configured || sqliteHomeEnv?.trim() || home
  return isShare(directory) ? null : { directory, stamp }
}

export async function codexGoalsAbsent(
  home: string,
  sqliteHomeEnv: string | null
): Promise<boolean> {
  const resolved = await codexDatabaseDirectory(home, sqliteHomeEnv)
  return resolved !== null && sqliteDatabaseAbsent(join(resolved.directory, 'goals_1.sqlite'))
}

// A hint can only dispatch a fresh worker read, never select a database or prove absence.
const lastLocalIndex = new Map<string, { config: string; path: string }>()

export async function codexStateAbsent({
  codexHomePath,
  sqliteHomeEnv,
  countSessions
}: {
  codexHomePath: string
  sqliteHomeEnv: string | null
  countSessions?: boolean
}): Promise<boolean> {
  const hint = lastLocalIndex.get(codexHomePath)
  if (hint && !sqliteHomeEnv?.trim()) {
    const stamp = await statStamp(join(codexHomePath, 'config.toml'))
    if (
      (stamp === 'missing' ? 'missing' : stamp?.token) === hint.config &&
      (await lstat(hint.path).then(
        () => true,
        () => false
      ))
    ) {
      return false
    }
    lastLocalIndex.delete(codexHomePath)
  }
  const resolved = await codexDatabaseDirectory(codexHomePath, sqliteHomeEnv)
  if (!resolved) {
    return false
  }
  const { directory, stamp: config } = resolved
  try {
    const entries = await readdir(directory)
    const candidate = entries.find((name) =>
      /^state_\d+\.sqlite(?:-wal|-journal|-shm)?$/i.test(name)
    )
    if (candidate) {
      if (config !== null && directory === codexHomePath && !sqliteHomeEnv?.trim()) {
        if (lastLocalIndex.size >= 32) {
          lastLocalIndex.clear()
        }
        lastLocalIndex.set(codexHomePath, { config, path: join(directory, candidate) })
      }
      return false
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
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
const lastHermesSubagentStampByKey = new Map<string, string>()
const MAX_HERMES_STAMP_ENTRIES = 64
// A write landing in the same coarse mtime tick as the stat (WAL reset rewriting in
// place at the same size, journal-mode page overwrites, FAT's 2s resolution, or
// ino === 0 platforms) can leave an identical stamp, so a stamp is only trusted once
// every file has been quiet for longer than the coarsest timestamp granularity.
const STAMP_SETTLE_MS = 3_000

type StatStamp = { token: string; newestMs: number } | 'missing' | null
type SqliteTripletStamp =
  | { missing: true }
  | { missing: false; token: string | null; settled: boolean }

function stampToken(info: Stats): string {
  return `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
}

async function statStamp(path: string): Promise<StatStamp> {
  try {
    const info = await stat(path)
    return {
      token: stampToken(info),
      newestMs: Math.max(info.mtimeMs, info.ctimeMs)
    }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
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

export async function probeHermesSubagents(query: HermesSubagentsQuery) {
  const key = `${query.dbPath}\0${query.parentSessionId}`
  const triplet = await readSqliteTripletStamp(query.dbPath)
  if (triplet.missing) {
    lastHermesSubagentStampByKey.delete(key)
    return { value: { status: 'missing', children: [] } satisfies HermesSubagentsReadResult }
  }
  const activeKey = query.activeChildIds?.length ? query.activeChildIds.join('\0') : ''
  const stamp = triplet.token !== null ? `${triplet.token}\0${activeKey}` : null
  if (
    !query.seed &&
    stamp !== null &&
    triplet.settled &&
    lastHermesSubagentStampByKey.get(key) === stamp
  ) {
    return { value: { status: 'unchanged', children: [] } satisfies HermesSubagentsReadResult }
  }
  lastHermesSubagentStampByKey.delete(key)
  if (!query.seed && stamp !== null && triplet.settled) {
    return {
      cache(result: HermesSubagentsReadResult) {
        if (result.status === 'ok' && !result.children.some((child) => child.hasMoreMessages)) {
          if (lastHermesSubagentStampByKey.size >= MAX_HERMES_STAMP_ENTRIES) {
            lastHermesSubagentStampByKey.delete(lastHermesSubagentStampByKey.keys().next().value!)
          }
          lastHermesSubagentStampByKey.set(key, stamp)
        }
      }
    }
  }
  return undefined
}

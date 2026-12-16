import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { readCodexConfiguredSqliteHome } from '../codex/configuration/toml/config-toml-shared-sqlite-home'

// Keep UNC (including WSL 9P) behind the worker's deadline and distro admission.
function isShare(path: string): boolean {
  return /^[\\/]{2}/.test(path)
}

export function isMissingPath(error: unknown): boolean {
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

export async function sqliteCompanionsAbsent(path: string): Promise<boolean> {
  const results = await Promise.all(
    ['-wal', '-journal', '-shm'].map((suffix) => absent(path + suffix))
  )
  return results.every(Boolean)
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

export async function codexStateAbsent({
  codexHomePath,
  sqliteHomeEnv,
  countSessions
}: {
  codexHomePath: string
  sqliteHomeEnv: string | null
  countSessions?: boolean
}): Promise<boolean> {
  const directory = await codexDatabaseDirectory(codexHomePath, sqliteHomeEnv)
  if (directory === null) {
    return false
  }
  try {
    const entries = await readdir(directory)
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

import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { isTransientSqliteContention } from '../../../sqlite/sqlite-read-failure'
import {
  getRuntimeMetadataPath,
  type RuntimeMetadata
} from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { writeSecureJsonFile } from '../../../../shared/secure-storage/secure-file'
import { loadDatabaseSync } from '../../../sqlite/sync-database-runtime'
import { clearRuntimeRestartMarker } from './runtime-restart-marker-file'

export type RuntimeMetadataOwner = Pick<RuntimeMetadata, 'pid' | 'runtimeId'>

// SQLite holds the OS writer lock across replacement retries and releases it even on process death.
function withMetadataLock<T>(path: string, update: () => T): T {
  const DatabaseSync = loadDatabaseSync()
  const lock = new DatabaseSync(`${path}.lock`, { timeout: 0 })
  try {
    lock.exec('BEGIN IMMEDIATE')
    return update()
  } finally {
    lock.close()
  }
}

// Never wait inside SQLite on the main thread. Recheck session and ownership on each attempt.
export async function retryMetadataLock<T>(
  attempt: (retry: boolean) => T | Promise<T>
): Promise<T> {
  const deadline = performance.now() + 1_000
  for (let count = 0; ; count++) {
    try {
      return await attempt(count > 0)
    } catch (error) {
      if (!isTransientSqliteContention(error) || performance.now() >= deadline) {
        throw error
      }
      await delay(Math.min(4 * 2 ** count, 64))
    }
  }
}

// Startup claims unconditionally. Refresh and reclaim replace only the owner they observed.
export function writeRuntimeMetadata(
  userDataPath: string,
  metadata: RuntimeMetadata,
  expected?: RuntimeMetadataOwner | null
): boolean {
  mkdirSync(userDataPath, { recursive: true, mode: 0o700 })
  const path = getRuntimeMetadataPath(userDataPath)
  return withMetadataLock(path, () => {
    if (expected !== undefined) {
      const current = readRuntimeMetadata(userDataPath, expected === null)
      if (current?.pid !== expected?.pid || current?.runtimeId !== expected?.runtimeId) {
        return false
      }
    }
    writeSecureJsonFile(path, metadata)
    void clearRuntimeRestartMarker(userDataPath)
    return true
  })
}

export function readRuntimeMetadata(
  userDataPath: string,
  allowMalformed = false
): RuntimeMetadata | null {
  try {
    return JSON.parse(readFileSync(getRuntimeMetadataPath(userDataPath), 'utf-8'))
  } catch (error) {
    if (
      (error instanceof Error && 'code' in error && error.code === 'ENOENT') ||
      (allowMalformed && error instanceof SyntaxError)
    ) {
      return null
    }
    throw error
  }
}

/** Off-thread twin of {@link readRuntimeMetadata} for pollers; a missing file is not an error. */
export async function readRuntimeMetadataAsync(
  userDataPath: string
): Promise<RuntimeMetadata | null> {
  let raw: string
  try {
    raw = await readFile(getRuntimeMetadataPath(userDataPath), 'utf-8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw error
  }
  return JSON.parse(raw) as RuntimeMetadata
}

/** Old-process teardown must not erase an updater handoff. */
export function clearRuntimeMetadataIfOwned(
  userDataPath: string,
  ownedPid: number,
  ownedRuntimeId: string
): Promise<void> {
  const path = getRuntimeMetadataPath(userDataPath)
  return retryMetadataLock(() =>
    withMetadataLock(path, () => {
      const current = readRuntimeMetadata(userDataPath)
      if (current?.pid === ownedPid && current.runtimeId === ownedRuntimeId) {
        rmSync(path, { force: true })
      }
    })
  )
}

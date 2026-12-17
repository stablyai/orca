import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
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
  const lock = new DatabaseSync(`${path}.lock`, { timeout: 1_000 })
  try {
    lock.exec('BEGIN IMMEDIATE')
    return update()
  } finally {
    lock.close()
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
): void {
  const path = getRuntimeMetadataPath(userDataPath)
  withMetadataLock(path, () => {
    const current = readRuntimeMetadata(userDataPath)
    if (current?.pid === ownedPid && current.runtimeId === ownedRuntimeId) {
      rmSync(path, { force: true })
    }
  })
}

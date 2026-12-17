import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isBunCompiledExecutable } from '../../shared/runtime/bun-compiled-executable'
import { resolveBundledBunAotWorkerPath } from '../worker-threads/bundled-bun-aot-workers'
import {
  resolveWorkerThreadEntryPath,
  type WorkerEntryLayout
} from '../worker-threads/worker-thread-entry-path'

// Electron-free: the OpenCode scanner reaches this from plain-Node processes too.

export const FOREIGN_SQLITE_READER_ENTRY_FILENAME = 'foreign-sqlite-reader-entry.js'

function foreignSqliteReaderEntryCandidates(runtimeDir: string): string[] {
  const bundled = resolveBundledBunAotWorkerPath(FOREIGN_SQLITE_READER_ENTRY_FILENAME)
  const baseDir = isBunCompiledExecutable() ? dirname(process.execPath) : runtimeDir
  // Shared chunks sit one directory below the built worker entries.
  return [
    ...(bundled ? [bundled] : []),
    join(baseDir, FOREIGN_SQLITE_READER_ENTRY_FILENAME),
    join(baseDir, '..', FOREIGN_SQLITE_READER_ENTRY_FILENAME)
  ]
}

export function findForeignSqliteReaderEntry(
  runtimeDir: string,
  pathExists: (path: string) => boolean = existsSync
): string {
  const candidates = foreignSqliteReaderEntryCandidates(runtimeDir)
  return candidates.find((candidate) => pathExists(candidate)) ?? candidates[0]!
}

/** The entry that exists, found off the main thread; null when the bundle is missing. */
export async function locateForeignSqliteReaderEntry(runtimeDir: string): Promise<string | null> {
  for (const candidate of foreignSqliteReaderEntryCandidates(runtimeDir)) {
    if (
      await access(candidate).then(
        () => true,
        () => false
      )
    ) {
      return candidate
    }
  }
  return null
}

export function resolveForeignSqliteReaderEntryPath(
  layout: WorkerEntryLayout,
  pathExists: (path: string) => boolean = existsSync
): string {
  if (layout.isPackaged && layout.resourcesPath) {
    return resolveWorkerThreadEntryPath(layout, FOREIGN_SQLITE_READER_ENTRY_FILENAME)
  }
  return findForeignSqliteReaderEntry(layout.moduleDir, pathExists)
}

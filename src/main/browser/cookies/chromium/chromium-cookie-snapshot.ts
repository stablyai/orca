import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copyForeignSqliteSnapshot } from '../../../sqlite/foreign-sqlite-snapshot'

const SNAPSHOT_ATTEMPTS = 5

export type ChromiumCookieSnapshot = {
  databasePath: string
  cleanup: () => void
}

type ChromiumCookieSnapshotOptions = {
  tempRoot?: string
  /** Copy's basename; SQLite finds the copied WAL only beside a DB of the same name. */
  fileName?: string
}

function removeSnapshotDirectory(path: string): void {
  // Windows may retain SQLite handles briefly after close; retry snapshot cleanup.
  rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
}

export function createChromiumCookieSnapshot(
  sourcePath: string,
  options: ChromiumCookieSnapshotOptions = {}
): ChromiumCookieSnapshot {
  const snapshotDir = mkdtempSync(join(options.tempRoot ?? tmpdir(), 'orca-cookie-import-'))
  const databasePath = join(snapshotDir, options.fileName ?? 'Cookies')
  let keepSnapshot = false

  try {
    if (copyForeignSqliteSnapshot(sourcePath, databasePath, { attempts: SNAPSHOT_ATTEMPTS })) {
      keepSnapshot = true
      return { databasePath, cleanup: () => removeSnapshotDirectory(snapshotDir) }
    }
    throw new Error('Chromium cookies database changed while creating a snapshot')
  } finally {
    if (!keepSnapshot) {
      removeSnapshotDirectory(snapshotDir)
    }
  }
}

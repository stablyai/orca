import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { openProfileStateDatabase } from './profile-state-database'
import {
  importProfileStateJson,
  readProfileStateSnapshot
} from '../documents/profile-state-documents'

const directories: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('profile state database pragmas', () => {
  it('falls back to DELETE when WAL shared memory fails and still reads and writes', () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-profile-pragmas-'))
    directories.push(directory)
    const databasePath = join(directory, 'profile-state.db')
    const profileId = 'journal-mode-test'
    const seed = openProfileStateDatabase(databasePath, profileId)
    importProfileStateJson(seed.db, '{"settings":{"theme":"dark"}}')
    seed.db.close()

    const pragma = Database.prototype.pragma
    vi.spyOn(Database.prototype, 'pragma').mockImplementation(function (
      this: InstanceType<typeof Database>,
      sql,
      options
    ) {
      if (sql === 'journal_mode = WAL') {
        // The real failure is SQLITE_IOERR_SHM on the -shm open that follows this pragma.
        throw Object.assign(new Error('disk I/O error'), {
          code: 'ERR_SQLITE_ERROR',
          errcode: 5386
        })
      }
      return pragma.call(this, sql, options)
    })
    const reopened = (() => {
      try {
        return openProfileStateDatabase(databasePath, profileId)
      } finally {
        vi.restoreAllMocks()
      }
    })()
    try {
      expect(reopened.journalMode).toBe('delete')
      expect(reopened.db.pragma('journal_mode', { simple: true })).toBe('delete')
      expect(reopened.db.pragma('synchronous', { simple: true })).toBe(2)
      importProfileStateJson(reopened.db, '{"settings":{"theme":"light"}}')
      expect(readProfileStateSnapshot(reopened.db).json).toBe('{"settings":{"theme":"light"}}')
    } finally {
      reopened.db.close()
    }
  })
})

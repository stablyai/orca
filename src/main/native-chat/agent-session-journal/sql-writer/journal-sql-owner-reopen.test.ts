import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { journalDomainDatabasePath } from '../database/journal-host-database'
import { JournalSqlOwner } from '../journal-sql-owner'
import { journalSqlWorkerPath } from './journal-sql-worker-bundle.test-fixture'

it('writes again once the database can be opened after a failed reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-journal-reopen-'))
  const filename = journalDomainDatabasePath(root)
  const owner = await JournalSqlOwner.start(filename, root, journalSqlWorkerPath(), {
    idleStopMs: 50
  })
  const write = () => owner.maintain({ kind: 'fork-source-release', token: 'none' })
  try {
    await owner.opened()
    await vi.waitFor(() => expect(owner.isWorkerActive).toBe(false), { timeout: 5_000 })
    await rename(filename, `${filename}.aside`)
    // SQLite can't open a folder; a full disk gives the same error when it can't create a file.
    await mkdir(filename)
    await expect(write()).rejects.toThrow('unable to open database file')

    await rm(filename, { recursive: true })
    await rename(`${filename}.aside`, filename)
    await expect(write()).resolves.not.toThrow()
  } finally {
    await owner.close().catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
})

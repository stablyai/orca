import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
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

it('retires a writer opened read-only after errcode 8 so the next write commits once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-journal-readonly-'))
  const filename = join(root, 'chat.db')
  const workerPath = journalSqlWorkerPath()
  const seed = await JournalSqlOwner.start(filename, root, workerPath, { idleStopMs: 0 })
  await seed.opened()
  await seed.close()

  await chmod(filename, 0o444)
  const owner = await JournalSqlOwner.start(filename, root, workerPath, { idleStopMs: 60_000 })
  try {
    await expect(owner.opened()).resolves.toBe(false)
    const firstError: unknown = await owner
      .maintain({
        kind: 'legacy-originals-keep',
        originals: [{ sessionId: 's1', value: 'first-failed', identity: 'id-1' }]
      })
      .catch((error: unknown) => error)
    expect(firstError).toBeInstanceOf(Error)
    const errcode =
      firstError && typeof firstError === 'object' && 'errcode' in firstError
        ? firstError.errcode
        : undefined
    expect(typeof errcode === 'number' ? errcode & 0xff : null).toBe(8)

    await chmod(filename, 0o644)
    await expect(
      owner.maintain({
        kind: 'legacy-originals-keep',
        originals: [{ sessionId: 's1', value: 'second-committed', identity: 'id-2' }]
      })
    ).resolves.toBe(true)

    await owner.close()
    const db = new Database(filename, { readonly: true, fileMustExist: true })
    try {
      const rows = db
        .prepare(
          "SELECT value FROM agent_session_store_meta WHERE key LIKE 'journal.legacy-original:%'"
        )
        .all()
      expect(rows).toEqual([{ value: 'second-committed' }])
    } finally {
      db.close()
    }
  } finally {
    await chmod(filename, 0o644).catch(() => {})
    await owner.close().catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
})

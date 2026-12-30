import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { journalDomainDatabasePath } from '../database/journal-host-database'
import { JournalIndeterminateWriteError, JournalSqlOwner } from '../journal-sql-owner'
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

it('writes again after an idle stop fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-journal-stop-'))
  const post = vi.spyOn(Worker.prototype, 'postMessage')
  const owner = await JournalSqlOwner.start(
    journalDomainDatabasePath(root),
    root,
    journalSqlWorkerPath(),
    { idleStopMs: 50 }
  )
  try {
    await owner.opened()
    post.mockImplementationOnce(() => {
      throw new Error('stop failed')
    })
    await vi.waitFor(() => expect(owner.isWorkerActive).toBe(false), { timeout: 5_000 })
    expect(post.mock.results.filter((result) => result.type === 'throw')).toHaveLength(1)
    await expect(
      owner.maintain({ kind: 'fork-source-release', token: 'none' })
    ).resolves.not.toThrow()
  } finally {
    post.mockRestore()
    await owner.close().catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
})

it('retires a writer opened read-only after errcode 8 so the next write commits once', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'orca-journal-readonly-'))
  const filename = join(root, 'chat.db')
  const workerPath = journalSqlWorkerPath()
  const target = { sessionId: 's1', epoch: 'e1', ownerToken: 'owner-1' }
  let owner: JournalSqlOwner | undefined
  try {
    const seed = await JournalSqlOwner.start(filename, root, workerPath, { idleStopMs: 0 })
    await seed.opened()
    await seed.maintain({
      kind: 'import-finish',
      header: {
        sessionId: target.sessionId,
        workspaceId: 'w1',
        epoch: target.epoch,
        head: {
          lastSequence: 0,
          highestFence: 0,
          contextBoundary: 0,
          lastActivityAt: 0,
          derivedTurnItemId: null,
          historyOrigin: null,
          queueFailureBoundary: 0,
          queuePauseMarks: { latestStop: null, resumedSequence: 0, reopenedSequence: 0 }
        }
      }
    })
    await seed.close()

    await chmod(filename, 0o444)
    // Skip where removing write mode does not stop SQLite from writing (e.g. root DAC override).
    const probe = new Database(filename)
    let blocksWrites = false
    try {
      probe.exec('UPDATE agent_session_store_meta SET value=value WHERE 0')
    } catch {
      blocksWrites = true
    } finally {
      probe.close()
    }
    if (!blocksWrites) {
      context.skip()
    }

    owner = await JournalSqlOwner.start(filename, root, workerPath, { idleStopMs: 60_000 })
    await expect(owner.opened()).resolves.toBe(false)
    const write = () =>
      owner!.write({
        target,
        operation: { kind: 'queue-reopen', fence: 1, cause: 'restart' },
        savedAt: 1
      })
    const firstError: unknown = await write().catch((error: unknown) => error)
    expect(firstError).toBeInstanceOf(Error)
    const errcode =
      firstError && typeof firstError === 'object' && 'errcode' in firstError
        ? firstError.errcode
        : undefined
    expect(typeof errcode === 'number' ? errcode & 0xff : null).toBe(8)

    await chmod(filename, 0o644)
    const commit = await write()
    expect(commit.cursor.sequence).toBe(1)

    await owner.close()
    const db = new Database(filename, { readonly: true, fileMustExist: true })
    try {
      const state = db
        .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
        .get(target.sessionId, target.epoch)
      const events = db
        .prepare('SELECT COUNT(*) AS count FROM journal_events WHERE session_id=? AND epoch=?')
        .get(target.sessionId, target.epoch)
      expect(Number(state?.last_sequence)).toBe(1)
      expect(Number(events?.count)).toBe(1)
    } finally {
      db.close()
    }
  } finally {
    await chmod(filename, 0o644).catch(() => {})
    await owner?.close().catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
})

it('refuses only the open chat whose write went unanswered when the writer dies', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-journal-unanswered-'))
  const post = vi.spyOn(Worker.prototype, 'postMessage')
  const owner = await JournalSqlOwner.start(join(root, 'chat.db'), root, journalSqlWorkerPath(), {
    idleStopMs: 0
  })
  const write = (sessionId: string, ownerToken: string) =>
    owner.write({
      target: { sessionId, epoch: 'e1', ownerToken },
      operation: { kind: 'queue-reopen', fence: 1, cause: 'restart' },
      savedAt: 1
    })
  try {
    await owner.opened()
    for (const sessionId of ['s1', 's2']) {
      await owner.maintain({
        kind: 'import-finish',
        header: {
          sessionId,
          workspaceId: 'w1',
          epoch: 'e1',
          head: {
            lastSequence: 0,
            highestFence: 0,
            contextBoundary: 0,
            lastActivityAt: 0,
            derivedTurnItemId: null,
            historyOrigin: null,
            queueFailureBoundary: 0,
            queuePauseMarks: { latestStop: null, resumedSequence: 0, reopenedSequence: 0 }
          }
        }
      })
    }
    post.mockImplementationOnce(function (this: Worker) {
      void this.terminate()
    })
    await expect(write('s1', 'first-open')).rejects.toBeInstanceOf(JournalIndeterminateWriteError)
    expect((await write('s2', 'other-chat')).cursor.sequence).toBe(1)
    await expect(write('s1', 'first-open')).rejects.toBeInstanceOf(JournalIndeterminateWriteError)
    expect((await write('s1', 'opened-again')).cursor.sequence).toBe(1)
  } finally {
    post.mockRestore()
    await owner.close().catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
})

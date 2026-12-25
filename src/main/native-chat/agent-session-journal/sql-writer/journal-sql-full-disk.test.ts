import type * as Fs from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { JournalForkStages } from '../forks/journal-fork-stages'
import { JournalSqlBatch } from './journal-sql-batch'
import { JournalSqlCommand } from '../writing/journal-sql-command'
import { restoreJournalSqlFailure } from '../journal-sql-failure'
import { runJournalSqlWorkerWrites } from './journal-sql-worker-writes'
import { classifyJournalOpenFailure } from '../replay/journal-open-failure'

const STATE = '/orca-chat-data'
const BLOCKS_1_TB = 250_000_000
const free = vi.hoisted(() => ({ state: 0, temp: 0 }))
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof Fs>()),
  statfsSync: (path: string) => ({
    bavail: path === STATE ? free.state : free.temp,
    bsize: 4096,
    blocks: BLOCKS_1_TB
  })
}))

afterEach(() => vi.restoreAllMocks())

function sqliteCannotOpen(): unknown {
  try {
    // Node's own binary is no folder, so nothing opens inside it.
    new DatabaseSync(join(process.execPath, 'journal.db'))
  } catch (error) {
    return error
  }
  throw new Error('expected node:sqlite to throw SQLITE_CANTOPEN')
}

/** What the host decides about a write the worker refused, inside its command or before it began. */
async function hostReads(error: unknown, refused: 'command' | 'begin'): Promise<string> {
  const database = new Database(':memory:')
  try {
    const forks = new JournalForkStages(database, STATE)
    const executor = new JournalSqlCommand(database, STATE, forks)
    const refuse = (): never => {
      throw error
    }
    if (refused === 'command') {
      vi.spyOn(forks, 'apply').mockImplementationOnce(refuse)
    } else {
      vi.spyOn(database, 'exec').mockImplementationOnce(refuse)
    }
    const { responses } = await runJournalSqlWorkerWrites(
      {
        database,
        executor,
        forks,
        stateDirectory: STATE,
        legacyCustody: undefined,
        destinationCurrent: () => true
      },
      new JournalSqlBatch(database),
      [
        {
          id: 1,
          command: {
            type: 'maintenance',
            operation: { kind: 'fork-source-hold', sessionId: 'session-1' }
          }
        }
      ],
      { urgent: true, readOnly: false, fault: undefined }
    )
    const response = responses[0]
    if (response?.type !== 'failed') {
      throw new Error('expected the write to be refused')
    }
    return classifyJournalOpenFailure(restoreJournalSqlFailure(response.error))
  } finally {
    database.close()
  }
}

it('reads a file SQLite could not create as a full disk only when its volume has no space', async () => {
  const cannotOpen = sqliteCannotOpen()
  for (const refused of ['command', 'begin'] as const) {
    Object.assign(free, { state: 330, temp: BLOCKS_1_TB })
    expect(await hostReads(cannotOpen, refused)).toBe('journalStorageFull')
    Object.assign(free, { state: BLOCKS_1_TB, temp: 330 })
    expect(await hostReads(cannotOpen, refused)).toBe('journalStorageFull')
    Object.assign(free, { state: 100_000, temp: 100_000 })
    expect(await hostReads(cannotOpen, refused)).toBe('journalUnavailable')
  }
  // The -shm file sits beside the database, so a full temp volume is not why it could not grow.
  const shmSize = Object.assign(new Error('disk I/O error'), {
    code: 'ERR_SQLITE_ERROR',
    errcode: 4874
  })
  Object.assign(free, { state: BLOCKS_1_TB, temp: 0 })
  expect(await hostReads(shmSize, 'command')).toBe('journalUnavailable')
  Object.assign(free, { state: 0, temp: BLOCKS_1_TB })
  expect(await hostReads(shmSize, 'command')).toBe('journalStorageFull')
})

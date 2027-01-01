import { afterEach, describe, expect, it, vi } from 'vitest'
import { JournalConversionStorageError } from './journal-conversion-storage-error'
import { JournalSqlConversions } from './journal-sql-conversions'
import { JournalSqlBackgroundMaintenance } from '../maintenance/journal-sql-background-maintenance'
import { JournalSqlActivity } from '../maintenance/journal-sql-activity'
import type { JournalSqlConversionReader, JournalSqlReaderPool } from '../journal-sql-reader-pool'
import type { JournalConversionStorage } from './journal-conversion-storage'
import type { JournalSqlMaintenanceResult } from '../journal-sql-maintenance'
import { journalSqlFailure, restoreJournalSqlFailure } from '../journal-sql-failure'
import { JournalSqlBatchError } from '../sql-writer/journal-sql-batch'

const GB = 1024 ** 3
const ROOM = { freeBytes: 60 * GB, totalBytes: 100 * GB, remainingBytes: 20 * GB }
// 20 GB free can't hold 1.5x a 20 GB original above the 10 GB floor.
const LOW = { freeBytes: 20 * GB, totalBytes: 100 * GB, remainingBytes: 20 * GB }

afterEach(() => {
  vi.restoreAllMocks()
})

function conversion(
  storage: (
    sessionId?: string,
    sizedAt?: string
  ) => JournalConversionStorage | null | Promise<JournalConversionStorage | null>,
  pages = 1,
  sessionIds = ['chat']
) {
  const writes: string[] = []
  const listedAfter: (string | null)[] = []
  const deleted = new Set<string>()
  const readers: Pick<
    JournalSqlReaderPool,
    'database' | 'compareLegacyChat' | 'importState' | 'prepareConversion' | 'conversionStorage'
  > = {
    database: async (read) => {
      if (read.kind === 'chat-exists') {
        return { kind: 'chat-exists', exists: !deleted.has(read.sessionId) }
      }
      if (read.kind === 'retired-heads') {
        return { kind: 'retired-heads', heads: [], through: null }
      }
      if (read.kind !== 'sessions') {
        return { kind: 'forgotten-chats', sessionIds: [] }
      }
      listedAfter.push(read.after)
      const after = read.after
      return {
        kind: 'sessions',
        sessions: sessionIds
          .filter((id) => !after || id > after)
          .map((sessionId) => ({ sessionId, epoch: null }))
      }
    },
    compareLegacyChat: async () => null,
    importState: async () => ({ state: 'converting', epoch: null }),
    prepareConversion: async (sessionId) => {
      let read = 0
      const reader = {
        header: { sessionId, workspaceId: 'workspace', epoch: 'epoch' },
        next: async () => (read++ < pages ? { kind: 'items' as const, rows: [] } : null),
        close: async () => {}
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: conversions use only header, next and close.
      return reader as unknown as JournalSqlConversionReader
    },
    conversionStorage: async (sessionId, sizedAt) => storage(sessionId, sizedAt)
  }
  const writer = {
    maintain: async (operation: { kind: string }): Promise<JournalSqlMaintenanceResult> => {
      writes.push(operation.kind)
      if (operation.kind === 'import-discard') {
        return { more: false, epoch: null }
      }
      if (operation.kind === 'import-page') {
        return true
      }
      if (operation.kind === 'import-finish') {
        return 'epoch'
      }
      // Idle upkeep finds nothing to do.
      return operation.kind === 'compaction-state'
        ? { kind: 'compaction-state', completedAt: Date.now() }
        : { more: false, epoch: null }
    }
  }
  const conversions = new JournalSqlConversions(writer, readers, async () => {})
  return { conversions, writes, readers, writer, listedAfter, deleted }
}

const deferred = expect.any(JournalConversionStorageError)

it('a delayed list of saved chats cannot replace a fork installed after the read', async () => {
  const { conversions } = conversion(() => ROOM)
  conversions.rememberReady('chat', 'fork')
  conversions.rememberListedHead('chat', 'previous')
  await expect(conversions.ensure('chat')).resolves.toBe('fork')
})

describe('JournalSqlConversions storage guard', () => {
  it('below the floor ends the whole pass and backs off, then resumes after the last chat it finished', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    let low = true
    const { conversions, writes, readers, writer, listedAfter } = conversion(
      (sessionId) =>
        sessionId === 'b' && low ? { freeBytes: 4 * GB, totalBytes: 100 * GB } : ROOM,
      1,
      ['a', 'b', 'c']
    )
    const compare = vi.spyOn(conversions, 'compareLegacyChats')
    const errors: unknown[] = []
    const maintenance = new JournalSqlBackgroundMaintenance(
      writer,
      readers,
      conversions,
      new JournalSqlActivity(),
      (error) => errors.push(error)
    )
    await maintenance.start()
    // The disk is at the floor at 'b': the pass ends there, and 'c' waits for the backoff too.
    expect(writes.filter((kind) => kind === 'import-finish')).toHaveLength(1)
    expect(conversions.deferred()).toBe(true)
    expect(errors).toEqual([deferred])
    low = false
    listedAfter.length = 0
    // The periodic tick after the backoff resumes after 'a', without comparing chats again.
    await vi.advanceTimersByTimeAsync(60_000)
    await maintenance.settled()
    maintenance.stop()
    vi.useRealTimers()
    expect(listedAfter[0]).toBe('a')
    expect(writes.filter((kind) => kind === 'import-finish')).toHaveLength(3)
    expect(compare).toHaveBeenCalledTimes(1)
    expect(errors).toEqual([deferred])
  })

  it('a write the disk refuses ends the pass and backs off, then converts that chat again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const { conversions, writes, readers, writer } = conversion(() => ROOM, 1, ['a', 'b', 'c'])
    // SQLite's full-disk error, wrapped by the writer's batch and carried across its worker.
    const full = restoreJournalSqlFailure(
      journalSqlFailure(
        new JournalSqlBatchError(
          'rolled-back',
          Object.assign(new Error('database or disk is full'), {
            code: 'ERR_SQLITE_ERROR',
            errcode: 13
          })
        )
      )
    )
    let refuse = true
    const maintain = writer.maintain
    writer.maintain = async (operation) => {
      const target = 'target' in operation ? operation.target : undefined
      if (
        refuse &&
        operation.kind === 'import-page' &&
        typeof target === 'object' &&
        target !== null &&
        'sessionId' in target &&
        target.sessionId === 'b'
      ) {
        writes.push('refused')
        throw full
      }
      return maintain(operation)
    }
    const errors: unknown[] = []
    const maintenance = new JournalSqlBackgroundMaintenance(
      writer,
      readers,
      conversions,
      new JournalSqlActivity(),
      (error) => errors.push(error)
    )
    await maintenance.start()
    // 'c' isn't tried while the disk refuses writes; 'b' keeps its unfinished rows for the retry.
    expect(writes.filter((kind) => kind === 'import-finish')).toHaveLength(1)
    expect(conversions.deferred()).toBe(true)
    expect(errors).toEqual([full])
    refuse = false
    await vi.advanceTimersByTimeAsync(60_000)
    await maintenance.settled()
    maintenance.stop()
    vi.useRealTimers()
    expect(writes.filter((kind) => kind === 'import-finish')).toHaveLength(3)
    expect(writes.filter((kind) => kind === 'refused')).toHaveLength(1)
    expect(errors).toEqual([full])
  })

  it('stops a big chat between batches once free space reaches the floor', async () => {
    let checks = 0
    const { conversions, writes } = conversion(
      () => (checks++ < 3 ? ROOM : { freeBytes: 4 * GB, totalBytes: 100 * GB }),
      10
    )
    await expect(conversions.ensure('chat', false)).rejects.toEqual(deferred)
    expect(writes.filter((kind) => kind === 'import-page')).toHaveLength(2)
    expect(writes).not.toContain('import-finish')
  })

  it('an open converts its chat below the floor, even while background conversion is deferred', async () => {
    const { conversions, writes } = conversion(() => ({ freeBytes: GB, totalBytes: 100 * GB }), 3)
    await expect(conversions.ensure('chat', false)).rejects.toEqual(deferred)
    await expect(conversions.ensure('chat')).resolves.toBe('epoch')
    expect(writes.filter((kind) => kind === 'import-page')).toHaveLength(3)
    expect(writes).toContain('import-finish')
  })

  it('a skipped chat does not hold later chats, logs one line per pass, and converts on the backoff pass', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    let low = true
    const asked: (string | undefined)[] = []
    const { conversions, writes, readers, writer } = conversion(
      (sessionId, sizedAt) => {
        if (sessionId === 'b') {
          asked.push(sizedAt)
          return low ? LOW : ROOM
        }
        return ROOM
      },
      1,
      ['a', 'b', 'c']
    )
    const errors: unknown[] = []
    const maintenance = new JournalSqlBackgroundMaintenance(
      writer,
      readers,
      conversions,
      new JournalSqlActivity(),
      (error) => errors.push(error)
    )
    await maintenance.start()
    expect(writes.filter((kind) => kind === 'import-finish')).toHaveLength(2)
    expect(errors).toEqual([new Error('journal conversion skipped 1 chats for storage')])
    expect(conversions.deferred()).toBe(true)
    low = false
    await vi.advanceTimersByTimeAsync(60_000)
    await maintenance.settled()
    maintenance.stop()
    vi.useRealTimers()
    expect(writes.filter((kind) => kind === 'import-finish')).toHaveLength(3)
    // The skip dropped its size, so the retry measured it again.
    expect(asked).toEqual([undefined, undefined])
    expect(errors).toHaveLength(1)
  })

  it('a chat deleted during the backoff is never re-imported', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    let low = true
    const { conversions, writes, readers, writer, deleted } = conversion(
      (sessionId) => (sessionId === 'b' && low ? LOW : ROOM),
      1,
      ['a', 'b']
    )
    const maintenance = new JournalSqlBackgroundMaintenance(
      writer,
      readers,
      conversions,
      new JournalSqlActivity(),
      () => {}
    )
    await maintenance.start()
    expect(writes.filter((kind) => kind === 'import-finish')).toHaveLength(1)
    // 'b' was skipped; the user deletes it, then space frees and the backoff pass retries.
    deleted.add('b')
    low = false
    await vi.advanceTimersByTimeAsync(60_000)
    await maintenance.settled()
    maintenance.stop()
    vi.useRealTimers()
    expect(writes.filter((kind) => kind === 'import-page')).toHaveLength(1)
    expect(writes.filter((kind) => kind === 'import-finish')).toHaveLength(1)
  })
})

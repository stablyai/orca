import { existsSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const fsFaults: { failSyncPath: string | null; failRmPath: string | null } = vi.hoisted(() => ({
  failSyncPath: null,
  failRmPath: null
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args)
      if (fsFaults.failSyncPath && String(args[0]) === fsFaults.failSyncPath && args[1] === 'a') {
        fsFaults.failSyncPath = null
        const realSync = handle.sync.bind(handle)
        let failedOnce = false
        handle.sync = async () => {
          if (!failedOnce) {
            failedOnce = true
            throw Object.assign(new Error('EIO'), { code: 'EIO' })
          }
          return realSync()
        }
      }
      return handle
    },
    rm: async (...args: Parameters<typeof actual.rm>) => {
      if (fsFaults.failRmPath && String(args[0]) === fsFaults.failRmPath) {
        fsFaults.failRmPath = null
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      }
      return actual.rm(...args)
    }
  }
})
import {
  WORKTREE_REMOVAL_JOURNAL_COMPACT_MIN_ENTRIES,
  readWorktreeRemovalRecords,
  resetWorktreeRemovalJournalState,
  worktreeRemovalJournalFile,
  worktreeRemovalRecordsFile,
  type WorktreeRemovalRecord
} from './worktree-removal-records'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals,
  persistWorktreeRemovalRecords,
  recordWorktreeRemoval,
  recordWorktreeTrashPath,
  setWorktreeRemovalRecordsDirectory
} from './worktree-removal-table'

function makeRecord(
  index: number,
  overrides: Partial<WorktreeRemovalRecord> = {}
): WorktreeRemovalRecord {
  return {
    worktreeId: `repo::wt-${index}`,
    repoId: 'repo',
    repoPath: '/repo',
    worktreePath: `/ws/wt-${index}`,
    branch: `branch-${index}`,
    head: '0'.repeat(40),
    deleteBranch: false,
    force: true,
    requestedAt: index,
    ...overrides
  }
}

describe('worktree removal journal crash recovery and compatibility', () => {
  const createdDirs: string[] = []

  afterEach(async () => {
    fsFaults.failSyncPath = null
    fsFaults.failRmPath = null
    vi.restoreAllMocks()
    await closeWorktreeRemovalRecords()
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    resetWorktreeRemovalJournalState()
    for (const dir of createdDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('recovers complete entries past a torn trailing append and truncates the torn tail before later writes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-removal-journal-crash-'))
    createdDirs.push(dir)
    setWorktreeRemovalRecordsDirectory(dir)

    const first = makeRecord(1)
    const second = makeRecord(2)
    pendingWorktreeRemovals.set(first.worktreeId, first)
    pendingWorktreeRemovals.set(second.worktreeId, second)
    await recordWorktreeRemoval(first)
    await recordWorktreeRemoval(second)

    const trash1 = '/ws/.orca-trash-11111111-2222-4333-8444-555555555555'
    await recordWorktreeTrashPath(first.worktreeId, trash1)

    // Simulate a crash mid-append: a truncated line with no trailing newline.
    await appendFile(
      worktreeRemovalJournalFile(dir),
      '{"version":1,"op":"upsert","record":{"worktreeId":"repo::torn',
      'utf-8'
    )

    // Simulate restart without closeWorktreeRemovalRecords().
    pendingWorktreeRemovals.clear()
    resetWorktreeRemovalJournalState(dir)
    const recovered = await readWorktreeRemovalRecords(dir)
    expect(recovered.map((r) => [r.worktreeId, r.trashPath])).toEqual([
      ['repo::wt-1', trash1],
      ['repo::wt-2', undefined]
    ])

    // Subsequent append after restart must truncate the torn tail so the new line stays valid JSON.
    setWorktreeRemovalRecordsDirectory(dir)
    const third = makeRecord(3)
    pendingWorktreeRemovals.set(third.worktreeId, third)
    await recordWorktreeRemoval(third)

    const afterNextWrite = await readWorktreeRemovalRecords(dir)
    expect(afterNextWrite.map((r) => r.worktreeId)).toEqual([
      'repo::wt-1',
      'repo::wt-2',
      'repo::wt-3'
    ])
  })

  it('reads legacy whole-file snapshots, compacts on orderly close, and ignores stale journals rewritten by older builds', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-removal-journal-compat-'))
    createdDirs.push(dir)

    const legacyRecord = makeRecord(1, {
      failure: { message: 'locked', failedAt: 100 }
    })
    await writeFile(
      worktreeRemovalRecordsFile(dir),
      JSON.stringify({ version: 1, removals: [legacyRecord] }),
      'utf-8'
    )

    expect(await readWorktreeRemovalRecords(dir)).toEqual([legacyRecord])

    // Load legacy record, add an incremental update, then close cleanly so the base snapshot is up to date.
    setWorktreeRemovalRecordsDirectory(dir)
    failedWorktreeRemovals.set(legacyRecord.worktreeId, legacyRecord)
    const added = makeRecord(2)
    pendingWorktreeRemovals.set(added.worktreeId, added)
    await recordWorktreeRemoval(added)
    expect(existsSync(worktreeRemovalJournalFile(dir))).toBe(true)

    await closeWorktreeRemovalRecords()
    expect(existsSync(worktreeRemovalJournalFile(dir))).toBe(false)

    const snapshotJson: unknown = JSON.parse(
      await readFile(worktreeRemovalRecordsFile(dir), 'utf-8')
    )
    expect(snapshotJson).toMatchObject({
      version: 1,
      journalId: expect.any(String),
      removals: [
        expect.objectContaining({ worktreeId: 'repo::wt-1' }),
        expect.objectContaining({ worktreeId: 'repo::wt-2' })
      ]
    })

    // Now append an uncompacted delete + upsert, simulate an older build overwriting the snapshot without journalId,
    // and verify a newer build does not resurrect records from the stale journal.
    setWorktreeRemovalRecordsDirectory(dir)
    pendingWorktreeRemovals.delete(added.worktreeId)
    await persistWorktreeRemovalRecords([added.worktreeId])
    const staleAdded = makeRecord(3)
    pendingWorktreeRemovals.set(staleAdded.worktreeId, staleAdded)
    await recordWorktreeRemoval(staleAdded)
    expect(existsSync(worktreeRemovalJournalFile(dir))).toBe(true)

    await writeFile(
      worktreeRemovalRecordsFile(dir),
      JSON.stringify({ version: 1, removals: [] }),
      'utf-8'
    )
    resetWorktreeRemovalJournalState(dir)
    expect(await readWorktreeRemovalRecords(dir)).toEqual([])
  })

  it('truncates an admission written before an fsync error so restart never replays a refused delete', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-removal-journal-fsync-'))
    createdDirs.push(dir)
    setWorktreeRemovalRecordsDirectory(dir)

    const kept = makeRecord(1)
    pendingWorktreeRemovals.set(kept.worktreeId, kept)
    await recordWorktreeRemoval(kept)

    fsFaults.failSyncPath = worktreeRemovalJournalFile(dir)
    const refused = makeRecord(2)
    await expect(recordWorktreeRemoval(refused)).rejects.toThrow('EIO')

    resetWorktreeRemovalJournalState(dir)
    expect((await readWorktreeRemovalRecords(dir)).map((r) => r.worktreeId)).toEqual(['repo::wt-1'])
  })

  it('keeps subsequent admissions readable when journal unlink fails during compaction and compacts on read-only close', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-removal-journal-unlink-'))
    createdDirs.push(dir)
    setWorktreeRemovalRecordsDirectory(dir)

    const first = makeRecord(1)
    pendingWorktreeRemovals.set(first.worktreeId, first)
    await recordWorktreeRemoval(first)

    fsFaults.failRmPath = worktreeRemovalJournalFile(dir)
    for (let i = 0; i < WORKTREE_REMOVAL_JOURNAL_COMPACT_MIN_ENTRIES - 1; i += 1) {
      await recordWorktreeTrashPath(
        first.worktreeId,
        `/ws/.orca-trash-00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      )
    }

    // Journal unlink failed during compaction, yet the next admission must use the new generation and survive restart.
    const second = makeRecord(2)
    pendingWorktreeRemovals.set(second.worktreeId, second)
    await recordWorktreeRemoval(second)

    resetWorktreeRemovalJournalState(dir)
    expect((await readWorktreeRemovalRecords(dir)).map((r) => r.worktreeId)).toEqual([
      'repo::wt-1',
      'repo::wt-2'
    ])

    // Read-only restart followed by clean close must still compact the leftover journal file.
    setWorktreeRemovalRecordsDirectory(dir)
    expect(existsSync(worktreeRemovalJournalFile(dir))).toBe(true)
    await closeWorktreeRemovalRecords()
    expect(existsSync(worktreeRemovalJournalFile(dir))).toBe(false)
    expect((await readWorktreeRemovalRecords(dir)).map((r) => r.worktreeId)).toEqual([
      'repo::wt-1',
      'repo::wt-2'
    ])
  })
})

import { existsSync } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as sidecarSnapshot from '../../filesystem/sidecar-snapshot-file'
import {
  WORKTREE_REMOVAL_JOURNAL_COMPACT_MIN_ENTRIES,
  readWorktreeRemovalRecords,
  resetWorktreeRemovalJournalState,
  worktreeRemovalJournalFile,
  worktreeRemovalRecordsFile,
  writeWorktreeRemovalRecords,
  type WorktreeRemovalRecord
} from './worktree-removal-records'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals,
  persistWorktreeRemovalRecords,
  recordWorktreeRemoval,
  recordWorktreeTrashPath,
  recordedWorktreeRemovals,
  setWorktreeRemovalRecordsDirectory
} from './worktree-removal-table'

function makeRecord(index: number): WorktreeRemovalRecord {
  return {
    worktreeId: `repo::wt-${index}`,
    repoId: 'repo',
    repoPath: '/repo',
    worktreePath: `/ws/wt-${index}`,
    branch: `branch-${index}`,
    head: '0'.repeat(40),
    deleteBranch: false,
    force: true,
    requestedAt: index
  }
}

describe('worktree removal journal perf contract', () => {
  const createdDirs: string[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    await closeWorktreeRemovalRecords()
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    resetWorktreeRemovalJournalState()
    for (const dir of createdDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps bytes written per sequential trash checkpoint O(1) across N=750 and 10N=7500 records', async () => {
    const measureSequentialCheckpoints = async (count: number): Promise<number> => {
      const dir = await mkdtemp(join(tmpdir(), `orca-removal-journal-${count}-`))
      createdDirs.push(dir)
      pendingWorktreeRemovals.clear()
      failedWorktreeRemovals.clear()

      const records: WorktreeRemovalRecord[] = []
      for (let i = 0; i < count; i += 1) {
        const record = makeRecord(i)
        records.push(record)
        pendingWorktreeRemovals.set(record.worktreeId, record)
        recordedWorktreeRemovals.add(record)
      }
      await writeWorktreeRemovalRecords(dir, () => records)
      setWorktreeRemovalRecordsDirectory(dir)

      const snapshotBefore = await stat(worktreeRemovalRecordsFile(dir))
      const updatedPaths = new Map<string, string>()

      for (let i = 0; i < 3; i += 1) {
        const id = `repo::wt-${i}`
        const trashPath = `/ws/.orca-trash-00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
        updatedPaths.set(id, trashPath)
        await recordWorktreeTrashPath(id, trashPath)
      }

      const snapshotAfter = await stat(worktreeRemovalRecordsFile(dir))
      const journalAfter = await stat(worktreeRemovalJournalFile(dir))
      expect(snapshotAfter.size).toBe(snapshotBefore.size)
      expect(snapshotAfter.mtimeMs).toBe(snapshotBefore.mtimeMs)

      const loaded = await readWorktreeRemovalRecords(dir)
      expect(loaded).toHaveLength(count)
      const byId = new Map(loaded.map((record) => [record.worktreeId, record]))
      for (const [id, trashPath] of updatedPaths) {
        expect(byId.get(id)?.trashPath).toBe(trashPath)
      }

      setWorktreeRemovalRecordsDirectory(null)
      return journalAfter.size
    }

    const bytesN = await measureSequentialCheckpoints(750)
    const bytes10N = await measureSequentialCheckpoints(7500)

    // Three single-record checkpoints must stay bounded independently of N (no whole-file rewrite).
    expect(bytesN).toBeLessThan(4_096)
    expect(bytes10N).toBeLessThan(4_096)
    expect(bytes10N / bytesN).toBeLessThan(1.5)
  })

  it('compacts the append-only journal once stale entries reach the bounded threshold', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-removal-journal-compact-'))
    createdDirs.push(dir)

    const record = makeRecord(1)
    pendingWorktreeRemovals.set(record.worktreeId, record)
    recordedWorktreeRemovals.add(record)
    await writeWorktreeRemovalRecords(dir, () => [record])
    setWorktreeRemovalRecordsDirectory(dir)

    let lastTrashPath = ''
    for (let i = 0; i < WORKTREE_REMOVAL_JOURNAL_COMPACT_MIN_ENTRIES - 1; i += 1) {
      lastTrashPath = `/ws/.orca-trash-00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      await recordWorktreeTrashPath(record.worktreeId, lastTrashPath)
    }
    expect(existsSync(worktreeRemovalJournalFile(dir))).toBe(true)

    lastTrashPath = `/ws/.orca-trash-00000000-0000-4000-8000-${String(WORKTREE_REMOVAL_JOURNAL_COMPACT_MIN_ENTRIES).padStart(12, '0')}`
    await recordWorktreeTrashPath(record.worktreeId, lastTrashPath)
    expect(existsSync(worktreeRemovalJournalFile(dir))).toBe(false)

    const loaded = await readWorktreeRemovalRecords(dir)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]?.trashPath).toBe(lastTrashPath)
  })

  it('bounds journal growth and compaction retries across N=750 and 10N=7500 when snapshot publication fails', async () => {
    const verifyFailureBound = async (count: number): Promise<void> => {
      const dir = await mkdtemp(join(tmpdir(), `orca-removal-journal-fail-${count}-`))
      createdDirs.push(dir)
      pendingWorktreeRemovals.clear()
      failedWorktreeRemovals.clear()

      const records: WorktreeRemovalRecord[] = []
      for (let i = 0; i < count; i += 1) {
        const record = makeRecord(i)
        record.failure = { message: 'locked', failedAt: 100 }
        records.push(record)
        failedWorktreeRemovals.set(record.worktreeId, record)
      }
      await writeWorktreeRemovalRecords(dir, () => records)
      setWorktreeRemovalRecordsDirectory(dir)

      const writeSpy = vi
        .spyOn(sidecarSnapshot, 'writeSidecarSnapshot')
        .mockRejectedValue(Object.assign(new Error('EACCES'), { code: 'EACCES' }))

      // Push N updates through the table to hit the compaction threshold while snapshot publication is denied.
      await persistWorktreeRemovalRecords(records.map((record) => record.worktreeId))
      expect(writeSpy).toHaveBeenCalledTimes(1)
      const journalSizeAfterFailure = (await stat(worktreeRemovalJournalFile(dir))).size

      // New admissions must be rejected before appending while compaction is blocked.
      for (let i = 0; i < 3; i += 1) {
        const extra = makeRecord(count + i)
        await expect(recordWorktreeRemoval(extra)).rejects.toThrow('EACCES')
      }
      expect((await stat(worktreeRemovalJournalFile(dir))).size).toBe(journalSizeAfterFailure)

      // In-flight settlement updates still persist incrementally without retrying a full snapshot on every call.
      const callsBeforeSettlement = writeSpy.mock.calls.length
      failedWorktreeRemovals.delete(records[0]!.worktreeId)
      await persistWorktreeRemovalRecords([records[0]!.worktreeId])
      expect(writeSpy.mock.calls.length).toBe(callsBeforeSettlement)

      // Restoring snapshot publication lets the next admission compact and heal cleanly.
      writeSpy.mockRestore()
      const healed = makeRecord(count + 10)
      pendingWorktreeRemovals.set(healed.worktreeId, healed)
      await recordWorktreeRemoval(healed)
      expect(await readWorktreeRemovalRecords(dir)).toHaveLength(count)

      setWorktreeRemovalRecordsDirectory(null)
    }

    await verifyFailureBound(750)
    await verifyFailureBound(7500)
  })
})

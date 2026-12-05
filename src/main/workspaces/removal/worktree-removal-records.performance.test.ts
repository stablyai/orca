import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as sidecarSnapshot from '../../filesystem/sidecar-snapshot-file'
import { readWorktreeRemovalRecords, type WorktreeRemovalRecord } from './worktree-removal-records'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals,
  persistWorktreeRemovalRecords,
  recordWorktreeRemoval,
  recordWorktreeTrashPath,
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

function makeTrashPath(index: number): string {
  return `/ws/.orca-trash-00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
}

describe('worktree removal records group-commit perf contract', () => {
  const createdDirs: string[] = []

  afterEach(async () => {
    await closeWorktreeRemovalRecords()
    setWorktreeRemovalRecordsDirectory(null)
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    vi.restoreAllMocks()
    for (const dir of createdDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('bounds snapshot writes across 750 concurrent removals and their 3 checkpoints', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-removal-gc-perf-'))
    createdDirs.push(dir)
    setWorktreeRemovalRecordsDirectory(dir)

    const writeSpy = vi.spyOn(sidecarSnapshot, 'writeSidecarSnapshot')
    const count = 750
    const records = Array.from({ length: count }, (_, i) => makeRecord(i))

    // Checkpoint 1: 750 concurrent durable admissions.
    await Promise.all(
      records.map((record) => {
        pendingWorktreeRemovals.set(record.worktreeId, record)
        return recordWorktreeRemoval(record)
      })
    )
    const writesAfterAdmissions = writeSpy.mock.calls.length
    expect(writesAfterAdmissions).toBeLessThanOrEqual(2)

    // Checkpoint 2: 750 concurrent trash-path updates.
    await Promise.all(
      records.map((record, i) => recordWorktreeTrashPath(record.worktreeId, makeTrashPath(i)))
    )
    const writesAfterTrash = writeSpy.mock.calls.length
    expect(writesAfterTrash - writesAfterAdmissions).toBeLessThanOrEqual(2)

    const loadedMidflight = await readWorktreeRemovalRecords(dir)
    expect(loadedMidflight).toHaveLength(count)
    expect(loadedMidflight.find((r) => r.worktreeId === 'repo::wt-749')?.trashPath).toBe(
      makeTrashPath(749)
    )

    // Checkpoint 3: 750 concurrent completions.
    await Promise.all(
      records.map((record) => {
        pendingWorktreeRemovals.delete(record.worktreeId)
        return persistWorktreeRemovalRecords()
      })
    )
    const totalWrites = writeSpy.mock.calls.length
    // 3 phases x <=2 rounds each (vs 2,250 writes without group commit).
    expect(totalWrites).toBeLessThanOrEqual(6)

    const loadedAfter = await readWorktreeRemovalRecords(dir)
    expect(loadedAfter).toHaveLength(0)
  })
})

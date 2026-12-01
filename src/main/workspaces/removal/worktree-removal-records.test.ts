import { existsSync } from 'node:fs'
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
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
})

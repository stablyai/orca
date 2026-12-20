// Finishing a delete begun before restart is no user act: a stopped WSL distro must not boot for it.
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const { deferred } = vi.hoisted((): { deferred: (() => unknown)[] } => ({ deferred: [] }))
vi.mock('../../wsl/discovery/wsl-distro-deferred-work', () => ({
  deferUntilWslDistroRunning: (_distro: string, _key: string, task: () => unknown) => {
    deferred.push(task)
    return () => {}
  }
}))

import {
  drainBackgroundWorktreeRemovals,
  loadWorktreeRemovalRecords,
  resumeInterruptedWorktreeRemovals,
  waitForPendingWorktreeRemoval
} from './worktree-background-removal'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from './worktree-removal-table'
import { writeWorktreeRemovalRecords, type WorktreeRemovalRecord } from './worktree-removal-records'

let scratchDir = ''

afterEach(async () => {
  deferred.length = 0
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await rm(scratchDir, { recursive: true, force: true })
})

async function deferInterruptedRemoval(): Promise<{
  record: WorktreeRemovalRecord
  run: ReturnType<typeof vi.fn>
}> {
  scratchDir = await mkdtemp(join(tmpdir(), 'removal-resume-wsl-'))
  const recordsDir = join(scratchDir, 'records')
  await mkdir(recordsDir, { recursive: true })
  const record: WorktreeRemovalRecord = {
    worktreeId: 'repo::\\\\wsl.localhost\\Ubuntu\\home\\dev\\checkout',
    repoId: 'repo',
    repoPath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo',
    worktreePath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\checkout',
    branch: 'feature',
    head: '',
    deleteBranch: false,
    force: true,
    requestedAt: 0
  }
  await writeWorktreeRemovalRecords(recordsDir, () => [record])
  await loadWorktreeRemovalRecords(recordsDir)
  const run = vi.fn(async () => ({}))

  resumeInterruptedWorktreeRemovals(
    () => ({ run, publish: () => {} }),
    async () => 'Ubuntu'
  )
  await vi.waitFor(() => expect(deferred).toHaveLength(1))
  return { record, run }
}

it('keeps an interrupted removal pending while its distro is stopped, then resumes it once it runs', async () => {
  const { record, run } = await deferInterruptedRemoval()

  expect(run).not.toHaveBeenCalled()
  expect(pendingWorktreeRemovals.has(record.worktreeId)).toBe(true)
  expect(failedWorktreeRemovals.has(record.worktreeId)).toBe(false)

  deferred[0]!()
  await drainBackgroundWorktreeRemovals()
  expect(run).toHaveBeenCalled()
})

it('resumes a held removal when the user deletes the checkout again', async () => {
  const { record, run } = await deferInterruptedRemoval()

  expect(waitForPendingWorktreeRemoval(record.worktreeId)).toBeDefined()

  await vi.waitFor(() => expect(run).toHaveBeenCalled())
  await drainBackgroundWorktreeRemovals()
})

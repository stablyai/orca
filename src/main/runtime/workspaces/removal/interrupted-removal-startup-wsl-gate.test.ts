// Startup resumes interrupted removals through the stopped-distro gate, not straight into Git (E9).
import { expect, it, vi } from 'vitest'
import type { WorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-records'

const { captured } = vi.hoisted(
  (): {
    captured: { stoppedDistroOf?: (record: WorktreeRemovalRecord) => Promise<string | null> }
  } => ({
    captured: {}
  })
)
vi.mock('../../../workspaces/removal/worktree-background-removal', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resumeInterruptedWorktreeRemovals: (
    _jobFor: unknown,
    stoppedDistroOf?: (record: WorktreeRemovalRecord) => Promise<string | null>
  ) => {
    captured.stoppedDistroOf = stoppedDistroOf
  }
}))
vi.mock('./interrupted-removal-stopped-distro', () => ({
  interruptedRemovalStoppedDistro: async (_store: unknown, record: WorktreeRemovalRecord) =>
    record.repoId === 'wsl-runtime-repo' ? 'Ubuntu' : null
}))

import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { InterruptedWorktreeRemovals } from './interrupted-worktree-removals'

it('hands startup resume the stopped-distro check for each interrupted removal', async () => {
  const unused = (): never => {
    throw new Error('starting the resume does not reach this')
  }
  new InterruptedWorktreeRemovals({
    getStore: () => partialRuntimeStore({}),
    endUnsharedTeammateWorkspaces: async () => {},
    stopPtys: unused,
    getJobPorts: unused,
    purge: unused,
    emitWorktreeLifecycle: unused,
    publish: unused
  }).finishAll()

  const record: WorktreeRemovalRecord = {
    worktreeId: 'wsl-runtime-repo::C:\\src\\app-feature',
    repoId: 'wsl-runtime-repo',
    repoPath: 'C:\\src\\app',
    worktreePath: 'C:\\src\\app-feature',
    branch: 'feature',
    head: '',
    deleteBranch: false,
    force: true,
    requestedAt: 0
  }
  expect(await captured.stoppedDistroOf?.(record)).toBe('Ubuntu')
})

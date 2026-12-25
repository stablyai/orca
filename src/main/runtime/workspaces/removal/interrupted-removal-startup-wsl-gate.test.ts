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

import { OrcaRuntimeWithResolveWorktreeRemovalTarget } from '../workspace-removal-target'

it('hands startup resume the stopped-distro check for each interrupted removal', async () => {
  const host = {
    store: {},
    localRemovalJobHost: () => ({}),
    endUnsharedTeammateWorkspaces: async () => {}
  }
  OrcaRuntimeWithResolveWorktreeRemovalTarget.prototype.finishInterruptedWorktreeRemovals.call(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only these members.
    host as unknown as OrcaRuntimeWithResolveWorktreeRemovalTarget
  )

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

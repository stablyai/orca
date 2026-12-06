import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import { WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS } from './workspace-cleanup-scan-primitives'
import { isWorkspaceCleanupCheckoutMissing } from './workspace-cleanup-missing-checkout'

const { isPathMissing } = vi.hoisted(() => ({ isPathMissing: vi.fn<() => Promise<boolean>>() }))
vi.mock('../worktrees/removal/worktree-removal-filesystem', () => ({
  isAlreadyRemovedWorktreePath: isPathMissing
}))

const fixtureRoot = join(tmpdir(), 'orca-cleanup-missing-probe')
const repo: Repo = {
  id: 'repo',
  path: join(fixtureRoot, 'repo'),
  displayName: 'Repo',
  badgeColor: '',
  addedAt: 0
}
const worktree = {
  path: join(fixtureRoot, 'repo-feature'),
  branch: 'refs/heads/feature',
  prunable: true,
  isMainWorktree: false
}

function probe(target: typeof worktree & { taskFolderMembers?: TaskFolderMemberCheckout[] }) {
  const onFilesystemStalled = vi.fn()
  const result = isWorkspaceCleanupCheckoutMissing(target, {
    repo,
    route: { kind: 'local', hostId: LOCAL_EXECUTION_HOST_ID },
    localGitOptions: {},
    onFilesystemStalled
  })
  return { result, onFilesystemStalled }
}

afterEach(() => {
  vi.useRealTimers()
  isPathMissing.mockReset()
})

describe('isWorkspaceCleanupCheckoutMissing', () => {
  it('reports a hung stat so the scan stops queueing more on that mount', async () => {
    vi.useFakeTimers()
    isPathMissing.mockReturnValue(new Promise(() => {}))
    const { result, onFilesystemStalled } = probe(worktree)
    await vi.advanceTimersByTimeAsync(WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS)
    await expect(result).resolves.toBe(false)
    expect(onFilesystemStalled).toHaveBeenCalledOnce()
  })

  it('keeps a task-folder anchor out of registration-only removal', async () => {
    isPathMissing.mockResolvedValue(true)
    const member: TaskFolderMemberCheckout = {
      memberId: 'other',
      displayName: 'Other',
      kind: 'git',
      sourcePath: join(fixtureRoot, 'other'),
      checkoutPath: join(fixtureRoot, 'task', 'other'),
      relativePath: 'other'
    }
    await expect(probe({ ...worktree, taskFolderMembers: [member] }).result).resolves.toBe(false)
    expect(isPathMissing).not.toHaveBeenCalled()
    await expect(probe(worktree).result).resolves.toBe(true)
  })
})

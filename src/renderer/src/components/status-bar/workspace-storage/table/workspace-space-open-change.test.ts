import { beforeEach, describe, expect, it, vi } from 'vitest'

const toastError = vi.hoisted(() => vi.fn())
const getRuntimeGitStatus = vi.hoisted(() => vi.fn())

vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ repos: [{ id: 'repo-1', connectionId: null }] }) }
}))
vi.mock('@/store/workspaces/selection/worktree-on-host-selector', () => ({
  getWorktreeOnHostFromState: () => ({
    id: 'wt-1',
    repoId: 'repo-1',
    path: '/repo',
    hostId: 'local'
  })
}))
vi.mock('@/store/repos/repo-host-identity', () => ({ repoMatchesHostIdentity: () => true }))
vi.mock('@/runtime/rpc/targets/runtime-client-target', () => ({
  ipcOrRuntimeTargetForHostId: () => ({ kind: 'local' })
}))
vi.mock('@/runtime/source-control/git/runtime-git-status-client', () => ({ getRuntimeGitStatus }))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorktree: vi.fn()
}))
vi.mock('../../../right-sidebar/source-control/listing/open-uncommitted-entry', () => ({
  openUncommittedEntry: vi.fn()
}))

import { revealWorkspaceSpaceChange } from './workspace-space-open-change'

describe('revealWorkspaceSpaceChange failure toast', () => {
  beforeEach(() => {
    toastError.mockReset()
    getRuntimeGitStatus.mockReset()
  })

  it("shows git's reason instead of the IPC wrapper and command line", async () => {
    getRuntimeGitStatus.mockRejectedValue(
      new Error(
        "Error invoking remote method 'git:status': Error: Command failed: git status --porcelain=v2\nfatal: not a git repository (or any of the parent directories): .git"
      )
    )

    await revealWorkspaceSpaceChange('wt-1', undefined, { path: 'a.ts', area: 'unstaged' })

    expect(toastError).toHaveBeenCalledWith('Could not open changes', {
      description: 'fatal: not a git repository (or any of the parent directories): .git'
    })
  })
})

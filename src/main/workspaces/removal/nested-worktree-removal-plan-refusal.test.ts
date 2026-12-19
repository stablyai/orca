import { expect, it, vi } from 'vitest'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import {
  readWorkspaceProcessesRefusal,
  WorkspaceProcessesRefusedError
} from '../../../shared/worktree/removal/workspace-processes-refusal'
import {
  removeNestedWorktreePlanChildren,
  withNestedPreservedBranches
} from './nested-worktree-removal-plan'

function worktree(path: string, branch: string): GitWorktreeInfo {
  return { path, head: '1111111', branch, isBare: false, isMainWorktree: false }
}

const processes = [{ pid: 4242, startedAt: 'Mon Dec  7 10:00:00 2026', command: 'node' }]

// IPC and RPC carry the refusal as plain data, so the toast only sees what survives serialization.
function readAcrossIpc(error: unknown) {
  expect(error).toBeInstanceOf(WorkspaceProcessesRefusedError)
  const data = error instanceof WorkspaceProcessesRefusedError ? error.data : null
  return readWorkspaceProcessesRefusal(JSON.parse(JSON.stringify(data)))
}

it('names the nested workspace a process refusal stopped at and the branches already kept', async () => {
  const leaf = worktree('/repo/parent/a/leaf', 'refs/heads/leaf')
  const child = worktree('/repo/parent/b', 'refs/heads/b')
  const parent = worktree('/repo/parent', 'refs/heads/parent')
  const removeChild = vi.fn(async (_worktreeId: string, target: GitWorktreeInfo) => {
    if (target.path === leaf.path) {
      return { preservedBranch: { branchName: 'leaf', head: '1111111' } }
    }
    throw new WorkspaceProcessesRefusedError(processes)
  })

  const error = await removeNestedWorktreePlanChildren(
    'repo-1',
    [leaf, child, parent],
    removeChild
  ).catch((caught: unknown) => caught)

  expect(readAcrossIpc(error)).toEqual({
    kind: 'worktree_workspace_processes_refused',
    processes,
    nested: { childPath: child.path, keptBranches: ['leaf'] }
  })
})

it("keeps the branches nested deletions kept when the parent's own delete is refused over processes", () => {
  const error = withNestedPreservedBranches(new WorkspaceProcessesRefusedError(processes), [
    { worktreeId: 'repo-1::/repo/parent/a', branchName: 'a', head: '1111111' }
  ])

  expect(readAcrossIpc(error)).toEqual({
    kind: 'worktree_workspace_processes_refused',
    processes,
    nested: { keptBranches: ['a'] }
  })
})

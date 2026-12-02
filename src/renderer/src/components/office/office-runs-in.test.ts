import { describe, expect, it } from 'vitest'
import type { OfficeCatalog } from './office-runs-in'
import { describeOfficeRunsIn, findOfficeWorktree } from './office-runs-in'

const WORKTREE = 'repo::/work/app'

/** The same workspace id listed by this computer and by an SSH host. */
function catalog(): OfficeCatalog {
  const row = (repoId: string, hostId: string, branch: string) => ({
    id: WORKTREE,
    repoId,
    hostId,
    branch,
    displayName: branch,
    isMainWorktree: true
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookups read only these fields.
  return {
    repos: [
      { id: 'repo-local', displayName: 'App (local)' },
      { id: 'repo-ssh', displayName: 'App (box)' }
    ],
    worktreesByRepo: {
      'repo-local': [row('repo-local', 'local', 'main')],
      'repo-ssh': [row('repo-ssh', 'ssh:box', 'remote-main')]
    },
    agentTaskGroupsByWorkspace: {}
  } as unknown as OfficeCatalog
}

describe('findOfficeWorktree', () => {
  it("finds the workspace on the office's saved host", () => {
    expect(findOfficeWorktree(catalog(), WORKTREE, 'ssh:box')?.repoId).toBe('repo-ssh')
    expect(findOfficeWorktree(catalog(), WORKTREE, 'local')?.repoId).toBe('repo-local')
  })

  it('treats an id listed on two hosts as missing when no host was saved', () => {
    expect(findOfficeWorktree(catalog(), WORKTREE, undefined)).toBeNull()
  })

  it("names the saved host's project and workspace", () => {
    expect(
      describeOfficeRunsIn(catalog(), { worktreeId: WORKTREE, executionHostId: 'ssh:box' })
    ).toMatchObject({ project: 'App (box)' })
  })
})

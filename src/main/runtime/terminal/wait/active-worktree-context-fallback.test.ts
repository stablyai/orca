import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { resolveRemoteWorkspaceContext } from './active-worktree-context-fallback'

const hostId = toRuntimeExecutionHostId('env 1')
const answer = { worktreeId: 'repo::/srv/wt', path: '/srv/wt', branch: 'main', displayName: 'wt' }

describe('resolveRemoteWorkspaceContext', () => {
  it('names the paired server a runtime host answered from, keeping the raw id', async () => {
    const paired = { workspaceContext: async () => answer }
    expect(await resolveRemoteWorkspaceContext(null, paired, 'repo::/srv/wt', hostId)).toEqual({
      ...answer,
      runtimeEnvironmentId: 'env 1'
    })
  })

  it('names no server for stored rows', async () => {
    const paired = { workspaceContext: async () => null }
    const store = {
      getRepos: () => [{ id: 'repo', displayName: 'Repo', executionHostId: hostId }]
    }
    const context = await resolveRemoteWorkspaceContext(store, paired, 'repo::/srv/wt', hostId)
    expect(context?.worktreeId).toBe('repo::/srv/wt')
    expect(context).not.toHaveProperty('runtimeEnvironmentId')
  })
})

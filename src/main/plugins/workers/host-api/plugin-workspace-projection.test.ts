import { describe, expect, it } from 'vitest'
import { projectPluginWorkspaceContext } from './plugin-workspace-projection'

describe('projectPluginWorkspaceContext workspace id', () => {
  const context = { worktreeId: 'repo::/srv/wt', branch: 'main', displayName: 'wt' }

  it('gives a paired server workspace its runtime: id, and any other the plain id', () => {
    expect(
      projectPluginWorkspaceContext({ ...context, runtimeEnvironmentId: 'env 1' }, [])?.workspaceId
    ).toBe('runtime:env%201|repo::/srv/wt')
    expect(projectPluginWorkspaceContext(context, [])?.workspaceId).toBe('repo::/srv/wt')
  })

  it('gives a WSL host workspace its listed runtime: id, not the raw repo::path id', () => {
    const rawId = 'repo-uuid::/home/me/proj'
    const wslContext = { worktreeId: rawId, branch: 'main', displayName: 'proj' }
    const workspaceId = projectPluginWorkspaceContext(
      { ...wslContext, runtimeEnvironmentId: 'wsl-env' },
      []
    )?.workspaceId
    expect(workspaceId).toBe('runtime:wsl-env|repo-uuid::/home/me/proj')
  })
})

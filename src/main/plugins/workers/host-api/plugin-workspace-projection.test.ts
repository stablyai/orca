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

  it('keeps a WSL workspace identity path-free', () => {
    expect(
      projectPluginWorkspaceContext(
        { ...context, identityKey: 'wt2:runtime%3Awsl%253AUbuntu:i1' },
        []
      )?.workspaceId
    ).toBe('identity:wt2:runtime%3Awsl%253AUbuntu:i1')
  })
})

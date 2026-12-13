import { describe, expect, it } from 'vitest'
import { attributePortToWorkspace } from './local-workspace-port-attribution'

function workspace(id: string, path: string) {
  return { id, repoId: 'repo', displayName: id, path }
}

describe('attributePortToWorkspace with a filesystem-root workspace', () => {
  const root = workspace('root', '/')

  it('attributes a cwd below the root to the root', () => {
    expect(attributePortToWorkspace({ cwd: '/tmp/project' }, [root])).toMatchObject({
      worktreeId: 'root',
      confidence: 'cwd'
    })
    expect(attributePortToWorkspace({ cwd: '/' }, [root])?.worktreeId).toBe('root')
  })

  it('prefers a deeper workspace and rejects sibling prefixes', () => {
    const workspaces = [root, workspace('project', '/tmp/project')]
    expect(attributePortToWorkspace({ cwd: '/tmp/project/src' }, workspaces)?.worktreeId).toBe(
      'project'
    )
    expect(attributePortToWorkspace({ cwd: '/tmp/project2' }, workspaces)?.worktreeId).toBe('root')
    expect(attributePortToWorkspace({ cwd: '/ab' }, [workspace('a', '/a')])).toBeUndefined()
  })

  it('does not claim ports by command line alone', () => {
    // Why: a root would otherwise own every process whose command line contains an absolute path.
    expect(
      attributePortToWorkspace({ commandLine: 'node /tmp/project/server.js' }, [root])
    ).toBeUndefined()
  })
})

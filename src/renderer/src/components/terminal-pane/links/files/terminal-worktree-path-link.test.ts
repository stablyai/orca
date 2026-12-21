import { describe, expect, it } from 'vitest'
import { resolveKnownWorktreeRootPathLink } from './terminal-worktree-path-link'

const SSH_ROOT = { id: 'repo-ssh::/srv/app', repoId: 'repo-ssh', path: '/srv/app' }
const LOCAL_ROOT = { id: 'repo-local::/srv/app', repoId: 'repo-local', path: '/srv/app' }
const state = {
  repos: [
    { id: 'repo-ssh', connectionId: 'box', executionHostId: 'ssh:box' as const },
    { id: 'repo-local', connectionId: null, executionHostId: 'local' as const }
  ],
  worktreesByRepo: { 'repo-ssh': [SSH_ROOT], 'repo-local': [LOCAL_ROOT] }
}
const linkFrom = (selectedHostId?: 'local') =>
  resolveKnownWorktreeRootPathLink('/srv/app', state, {
    target: { kind: 'local' },
    worktreeId: SSH_ROOT.id,
    worktreePath: SSH_ROOT.path,
    selectedHostId
  })

describe('a root link from an SSH workspace', () => {
  it('opens the local root when the local host was selected', () => {
    expect(linkFrom('local')).toEqual({
      id: LOCAL_ROOT.id,
      path: LOCAL_ROOT.path,
      executionHostId: 'local'
    })
    expect(linkFrom()?.executionHostId).toBe('ssh:box')
  })
})

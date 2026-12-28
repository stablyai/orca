import { describe, expect, it } from 'vitest'
import { getWorktreeOnHostFromState } from './worktree-on-host-selector'

describe('getWorktreeOnHostFromState', () => {
  it('finds an unstamped local row when selecting the local host', () => {
    const row = { id: 'shared', repoId: 'repo' }
    const state = { worktreesByRepo: { repo: [row] } } as never
    expect(getWorktreeOnHostFromState(state, 'shared', 'local')).toBe(row)
  })

  it('finds a paired SSH row through its runtime owner environment', () => {
    const row = {
      id: 'shared',
      repoId: 'repo',
      hostId: 'ssh:target',
      runtimeOwnerEnvironmentId: 'env'
    }
    const state = { worktreesByRepo: { repo: [row] } } as never
    expect(getWorktreeOnHostFromState(state, 'shared', 'runtime:env')).toBe(row)
  })
})

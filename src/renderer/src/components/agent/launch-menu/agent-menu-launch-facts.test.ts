import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { findRepoForExecutionHost } from './agent-menu-launch-facts'

const makeRepo = (overrides: Partial<Repo> & Pick<Repo, 'id' | 'path'>): Repo => ({
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0,
  ...overrides
})

describe('findRepoForExecutionHost', () => {
  it('selects the repo row belonging to the target execution host when ids collide across hosts', () => {
    const local = makeRepo({ id: 'repo-1', path: '/Users/dev/app', executionHostId: 'local' })
    const hostA = makeRepo({
      id: 'repo-1',
      path: '/srv/a/app',
      executionHostId: 'runtime:env-a'
    })
    const hostB = makeRepo({
      id: 'repo-1',
      path: '/srv/b/app',
      executionHostId: 'runtime:env-b'
    })

    expect(findRepoForExecutionHost([local, hostA, hostB], 'repo-1', 'runtime:env-b')).toBe(hostB)
    expect(
      findRepoForExecutionHost([local, hostA, hostB], 'repo-1', 'runtime:env-c')
    ).toBeUndefined()
    expect(findRepoForExecutionHost([local, hostA, hostB], 'repo-1', undefined)).toBeUndefined()
    expect(findRepoForExecutionHost([hostB], 'repo-1', undefined)).toBe(hostB)
  })
})

import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { matchesRepositoryIdentitySearch } from './repository-identity-search'

function createRepo(displayName: string, path: string): Repo {
  return {
    id: 'repo-1',
    displayName,
    path,
    badgeColor: '#000000',
    addedAt: 0
  }
}

describe('matchesRepositoryIdentitySearch', () => {
  it('matches accented repository names with both accented and plain-ASCII queries', () => {
    const repo = createRepo('Café', '/tmp/repos/yapay-zekâ')
    expect(matchesRepositoryIdentitySearch('café', repo)).toBe(true)
    expect(matchesRepositoryIdentitySearch('cafe', repo)).toBe(true)
    expect(matchesRepositoryIdentitySearch('yapay-zeka', repo)).toBe(true)
    expect(matchesRepositoryIdentitySearch('   ', repo)).toBe(false)
  })
})

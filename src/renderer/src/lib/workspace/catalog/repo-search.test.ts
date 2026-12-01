import { describe, expect, it } from 'vitest'
import { searchRepos } from './repo-search'

describe('searchRepos', () => {
  it('finds a project whose name macOS stored decomposed (NFD) from a composed query', () => {
    const name = '블로그'.normalize('NFD')
    const repo = {
      id: 'r',
      displayName: name,
      path: `/Users/me/${name}`,
      badgeColor: '',
      addedAt: 0
    }
    expect(searchRepos([repo], '블로그')).toEqual([repo])
  })
})

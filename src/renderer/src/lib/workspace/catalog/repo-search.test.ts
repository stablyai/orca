import { describe, expect, it } from 'vitest'
import { searchRepos } from './repo-search'

function decomposedRepo(name: string) {
  const displayName = name.normalize('NFD')
  return { id: name, displayName, path: `/Users/me/${displayName}`, badgeColor: '', addedAt: 0 }
}

describe('searchRepos', () => {
  it('finds a project whose name macOS stored decomposed (NFD) from a composed query', () => {
    const repo = decomposedRepo('블로그')
    expect(searchRepos([repo], '블로그')).toEqual([repo])
  })

  it('finds a composed project name from a query pasted decomposed (NFD)', () => {
    const repo = { ...decomposedRepo('블로그'), displayName: '블로그', path: '/Users/me/블로그' }
    expect(searchRepos([repo], '블로그'.normalize('NFD'))).toEqual([repo])
  })

  it('still finds a decomposed accented name from a query typed without the accent', () => {
    const repo = decomposedRepo('Café')
    expect(searchRepos([repo], 'cafe')).toEqual([repo])
  })
})

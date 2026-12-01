import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { searchRepos } from './repo-search'

function project(name: string): Repo {
  return { id: name, displayName: name, path: `/Users/me/Desktop/${name}` } as Repo
}

describe('searchRepos', () => {
  it('finds a project by its composed Korean name', () => {
    expect(searchRepos([project('블로그')], '블로그')).toHaveLength(1)
  })

  it.each([
    ['블로그', '블로그'],
    ['Café', 'café'],
    ['アプリ開発', 'アプリ']
  ])('finds %s when macOS stored the folder name decomposed', (name, query) => {
    expect(searchRepos([project(name.normalize('NFD'))], query)).toHaveLength(1)
  })

  it('finds a composed name from a decomposed query pasted from Finder', () => {
    expect(searchRepos([project('블로그')], '블로그'.normalize('NFD'))).toHaveLength(1)
  })

  it('finds a project by a decomposed folder in its path', () => {
    const repo = {
      id: 'r',
      displayName: 'blog',
      path: `/Users/me/${'문서'.normalize('NFD')}/blog`
    } as Repo
    expect(searchRepos([repo], '문서')).toHaveLength(1)
  })
})

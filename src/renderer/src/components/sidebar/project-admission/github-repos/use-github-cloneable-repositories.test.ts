import { describe, expect, it } from 'vitest'
import type { GitHubCloneableRepository } from '../../../../../../shared/github/repositories/github-cloneable-repository'
import {
  filterRepositoriesByName,
  mergeRepositoryResults
} from './use-github-cloneable-repositories'

function repo(fullName: string): GitHubCloneableRepository {
  return {
    fullName,
    description: null,
    isPrivate: false,
    isFork: false,
    pushedAt: null,
    cloneUrl: `https://github.com/${fullName}.git`
  }
}

describe('filterRepositoriesByName', () => {
  it('matches owner or name case-insensitively', () => {
    const repos = [repo('acme/Widgets'), repo('octo/tools')]
    expect(filterRepositoriesByName(repos, 'widg').map((r) => r.fullName)).toEqual(['acme/Widgets'])
    expect(filterRepositoriesByName(repos, 'OCTO/').map((r) => r.fullName)).toEqual(['octo/tools'])
  })

  it('returns everything for a blank filter', () => {
    expect(filterRepositoriesByName([repo('a/b')], '  ')).toHaveLength(1)
  })
})

describe('mergeRepositoryResults', () => {
  it('keeps own repos first and drops duplicate search hits', () => {
    const merged = mergeRepositoryResults([repo('me/app')], [repo('Me/App'), repo('other/app')])
    expect(merged.map((r) => r.fullName)).toEqual(['me/app', 'other/app'])
  })
})

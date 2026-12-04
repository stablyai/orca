import { describe, expect, it } from 'vitest'
import { filterGitHubMentionOptions } from '@/components/github/github-mention-option-filter'
import { findMentionQuery } from './query'

const people = [
  { login: 'octocat', name: '김철수' },
  { login: 'hubot', name: 'José Álvarez' },
  { login: 'monalisa', name: 'Mona Lisa' }
]

describe('findMentionQuery', () => {
  it.each([
    ['리뷰 부탁드려요 @김철', '김철', 'octocat'],
    ['cc @josé', 'josé', 'hubot']
  ])('reads a name typed outside ASCII after @ in %j', (value, typed, login) => {
    const query = findMentionQuery(value, value.length)

    expect(query).toEqual({ atIndex: value.indexOf('@'), query: typed })
    expect(
      filterGitHubMentionOptions(people, query?.query ?? '').map((person) => person.login)
    ).toEqual([login])
  })

  it('reads an Enterprise Managed User login with an underscore', () => {
    const value = 'cc @octocat_ac'

    expect(findMentionQuery(value, value.length)).toEqual({ atIndex: 3, query: 'octocat_ac' })
  })
})

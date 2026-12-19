import { expect, it } from 'vitest'
import { filterReviewerCandidates } from './reviewer-candidate-search'

it('finds a reviewer whatever accent form the name and the query use', () => {
  const users = [
    { login: 'hubot', name: 'José Álvarez'.normalize('NFD'), avatarUrl: '' },
    { login: 'octocat', name: 'Mona', avatarUrl: '' }
  ]
  const find = (query: string): string[] =>
    filterReviewerCandidates(users, query, 'octocat').map((user) => user.login)
  expect(find(' José '.normalize('NFC'))).toEqual(['hubot'])
  expect(find('HUB')).toEqual(['hubot'])
  expect(find('@hubot')).toEqual(['hubot'])
  expect(find('mona')).toEqual([])
})

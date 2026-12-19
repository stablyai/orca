import { expect, it } from 'vitest'
import { gitLabSearchParam } from './gitlab-search-param'

it('maps a bare #N or !N reference to the IID filter and other text to search', () => {
  expect(gitLabSearchParam(' !12 ', '!')).toBe('&iids[]=12')
  expect(gitLabSearchParam(' #12 ', '#')).toBe('&iids[]=12')
  expect(gitLabSearchParam('#12', '!')).toBe('&search=%2312')
  expect(gitLabSearchParam('fix !12 login', '!')).toBe('&search=fix%20!12%20login')
  expect(gitLabSearchParam('  ', '#')).toBe('')
})

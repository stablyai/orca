import { expect, it } from 'vitest'
import { parseProjectPaste } from './project-view-reference'

it('normalizes www.github.com project URLs to github.com', () => {
  expect(parseProjectPaste('https://www.github.com/orgs/stablyai/projects/1')).toEqual({
    kind: 'org',
    owner: 'stablyai',
    number: 1,
    host: 'github.com'
  })

  expect(parseProjectPaste('https://WWW.GITHUB.COM/users/alice/projects/2/views/3')).toEqual({
    kind: 'user',
    owner: 'alice',
    number: 2,
    host: 'github.com',
    viewNumber: 3
  })
})

it('preserves non-github.com enterprise hosts when explicitly allowed', () => {
  expect(
    parseProjectPaste('https://www.enterprise.local/orgs/acme/projects/5', 'www.enterprise.local')
  ).toEqual({
    kind: 'org',
    owner: 'acme',
    number: 5,
    host: 'www.enterprise.local'
  })
})

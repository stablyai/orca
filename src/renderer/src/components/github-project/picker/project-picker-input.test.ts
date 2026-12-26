import { expect, it } from 'vitest'
import { parseProjectInput } from './project-picker-input'

it('normalizes www.github.com project URLs to github.com', () => {
  expect(parseProjectInput('https://www.github.com/orgs/stablyai/projects/1')).toEqual({
    owner: 'stablyai',
    number: 1,
    host: 'github.com',
    viewNumber: undefined
  })

  expect(parseProjectInput('https://WWW.GITHUB.COM/users/alice/projects/2/views/3')).toEqual({
    owner: 'alice',
    number: 2,
    host: 'github.com',
    viewNumber: 3
  })
})

it('preserves non-github.com enterprise hosts', () => {
  expect(parseProjectInput('https://www.enterprise.local/orgs/acme/projects/5')).toEqual({
    owner: 'acme',
    number: 5,
    host: 'www.enterprise.local',
    viewNumber: undefined
  })
})

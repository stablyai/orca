import { expect, it } from 'vitest'
import { pickPushRemoteUrl } from './pull-request-push-target'

const sshUrl = 'git@github.com:fork/repo.git'
const cloneUrl = 'https://github.com/fork/repo.git'

it.each([
  ['git+ssh://git@github.com/org/repo.git', sshUrl],
  ['https://github.com/org/repo.git', cloneUrl]
])('chooses the fork push URL for origin %s', (originUrl, expected) => {
  expect(pickPushRemoteUrl({ originUrl, cloneUrl, sshUrl })).toBe(expected)
})

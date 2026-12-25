import { expect, it } from 'vitest'
import { refuseOlderLaunchLogin } from './slow-start-launch-login'

const login = (accountId: string, expiresAt?: number): string =>
  JSON.stringify({ tokens: { account_id: accountId, expires_at: expiresAt } })
const launch = (launchLogin: string, updatedHome?: string) => () =>
  refuseOlderLaunchLogin({
    oldLogin: login('a', 200),
    launchHome: '/home/dev/.codex',
    updatedHome,
    reads: [
      { linuxPath: '/home/dev/.codex', read: { kind: 'present', contents: launchLogin } },
      { linuxPath: '/accounts/a', read: { kind: 'present', contents: login('a', 100) } }
    ]
  })

it('refuses a launch on an older or incomparable login, and nothing else', () => {
  expect(launch(login('a', 100))).toThrow()
  expect(launch(login('a', 100), '/accounts/a')).toThrow()
  expect(launch(login('a'), '/home/dev/.codex')).toThrow()
  expect(launch('not json')).toThrow()
  expect(launch(login('a', 100), '/home/dev/.codex')).not.toThrow()
  expect(launch(login('a', 300))).not.toThrow()
  expect(launch(login('b', 100))).not.toThrow()
})

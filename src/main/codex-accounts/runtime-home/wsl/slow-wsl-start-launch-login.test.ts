import { expect, it } from 'vitest'
import { refuseOlderLaunchLogin } from './slow-wsl-start-launch-login'

const login = (accountId: string, expiresAt?: number): string =>
  JSON.stringify({ tokens: { account_id: accountId, expires_at: expiresAt } })
const read = (contents: string) => ({ kind: 'present' as const, contents })
const homes = [{ accountId: null, linuxPath: '/home/dev/.codex' }]
const launch = (launchLogin: string, match: 'none' | 'ambiguous') => () =>
  refuseOlderLaunchLogin({
    runtimeAuthContents: login('a', 200),
    launchHomeLinuxPath: '/home/dev/.codex',
    match: { kind: match },
    homes,
    reads: [read(launchLogin)]
  })

it('refuses an older or incomparable login the drain will not update, and nothing else', () => {
  expect(launch(login('a', 100), 'ambiguous')).toThrow()
  expect(launch(login('a'), 'none')).toThrow()
  // The drain promotes into the launch home itself, the launch login is newer, or it is someone else's.
  expect(launch(login('a', 100), 'none')).not.toThrow()
  expect(launch(login('a', 300), 'ambiguous')).not.toThrow()
  expect(launch(login('b', 100), 'ambiguous')).not.toThrow()
})

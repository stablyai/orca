import { expect, it } from 'vitest'
import { fetchCursorRateLimits } from './cursor-fetcher'

// A store that couldn't be read says nothing about the login: the usage row must not turn into
// "not signed in" (the roster treats missing-credentials as a confirmed sign-out).
it('reports an unreadable Cursor login as unavailable credentials, never missing ones', async () => {
  const usage = await fetchCursorRateLimits({
    authReadResult: {
      status: 'unavailable',
      error: 'Unable to read the Cursor login from the macOS Keychain',
      store: 'macos-keychain'
    }
  } as Parameters<typeof fetchCursorRateLimits>[0])
  expect(usage.usageMetadata?.failureKind).toBe('keychain-unavailable')
  expect(usage.status).not.toBe('unavailable')
})

it('still reports a Cursor login that is not there as missing', async () => {
  const usage = await fetchCursorRateLimits({ authReadResult: { status: 'missing' } })
  expect(usage.usageMetadata?.failureKind).toBe('missing-credentials')
})

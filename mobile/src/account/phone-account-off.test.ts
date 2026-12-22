import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('stays off in a release build, where Home starts as it did before sign-in', async () => {
  vi.stubGlobal('__DEV__', false)
  vi.stubEnv('EXPO_PUBLIC_ORCA_ACCOUNT_STAND_IN', 'signed-in')
  const { accountOn, phoneAccount, startsWithSignIn } = await import('./phone-account')
  const state = phoneAccount.getState()
  expect(state).toBe('off')
  expect(startsWithSignIn(state)).toBe(false)
  // Feed's empty state shows the account's screen only when this holds one.
  expect(accountOn(state)).toBeNull()
})

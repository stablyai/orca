import { afterEach, expect, it, vi } from 'vitest'
import { translate } from '../i18n/mobile-i18n'

vi.mock('lucide-react-native', () => ({ UserRound: 'UserRound' }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('stays off in a release build, where Home and Settings are as they were before sign-in', async () => {
  vi.stubGlobal('__DEV__', false)
  vi.stubEnv('EXPO_PUBLIC_ORCA_ACCOUNT_STAND_IN', 'signed-in')
  const { accountOn, phoneAccount, startsWithSignIn } = await import('./phone-account')
  const state = phoneAccount.getState()
  expect(state).toBe('off')
  expect(startsWithSignIn(state)).toBe(false)
  // Feed's empty state shows the account's screen only when this holds one.
  expect(accountOn(state)).toBeNull()
  const { accountSettingsItem } = await import('./account-settings-item')
  expect(accountSettingsItem(state, () => {}, translate)).toBeUndefined()
})

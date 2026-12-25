import { afterEach, expect, it, vi } from 'vitest'
import { translate } from '../i18n/mobile-i18n'

const touched = vi.hoisted((): string[] => [])

vi.mock('lucide-react-native', () => ({ UserRound: 'UserRound' }))
vi.mock('react-native', () => ({
  Platform: { OS: 'android', constants: {} },
  AppState: { addEventListener: () => void touched.push('app state') }
}))
vi.mock('expo-constants', () => ({ default: {} }))
// Loading it is what needs the native part, so a start must not even do that.
vi.mock('expo-web-browser', () => {
  touched.push('browser')
  return { openAuthSessionAsync: async () => ({ type: 'cancel' }) }
})
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async () => void touched.push('keychain'),
  setItemAsync: async () => void touched.push('keychain'),
  deleteItemAsync: async () => void touched.push('keychain')
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async () => void touched.push('storage'),
    setItem: async () => void touched.push('storage'),
    removeItem: async () => void touched.push('storage')
  }
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

// Its first import compiles every module, so it gets longer than the default.
it('stays off in a release build: the app is as it was, and nothing is asked, read or stored', async () => {
  vi.stubGlobal('__DEV__', false)
  vi.stubEnv('EXPO_PUBLIC_ORCA_ACCOUNT_SERVICE', 'http://127.0.0.1:8787')
  vi.stubEnv('EXPO_PUBLIC_ORCA_COMPUTERS_SERVICE', 'http://127.0.0.1:8788')
  vi.stubGlobal('fetch', async () => {
    touched.push('network')
    return Response.json({ clientId: 'orca-mobile' })
  })
  const { accountOn, phoneAccount, startsWithSignIn } = await import('./phone-account')
  const stop = phoneAccount.start()
  await phoneAccount.takeReturn('orca://auth?code=code&state=state')
  await phoneAccount.freshToken()
  await phoneAccount.signIn({ method: 'google' })
  await phoneAccount.signOut()
  await phoneAccount.previewDeletion()
  await phoneAccount.startDeletion('alex@example.com')
  stop()
  const { phoneComputers } = await import('./computers/phone-computers')
  phoneComputers.start(async () => void touched.push('removal'))()
  await phoneComputers.refresh()
  const state = phoneAccount.getState()
  expect(state).toBe('off')
  expect(startsWithSignIn(state)).toBe(false)
  // Feed's empty state shows the account's screen only when this holds one.
  expect(accountOn(state)).toBeNull()
  const { accountSettingsItem } = await import('./account-settings-item')
  expect(accountSettingsItem(state, () => {}, translate)).toBeUndefined()
  expect(touched).toEqual([])
}, 60_000)

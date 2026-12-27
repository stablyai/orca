import { beforeEach, expect, it, vi } from 'vitest'

const STORAGE_KEY = 'orca:pushDismissalWatermarks:v1'
const stored = new Map<string, string>()
let readError: Error | null = null

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: (key: string) =>
      readError ? Promise.reject(readError) : Promise.resolve(stored.get(key) ?? null),
    setItem: async (key: string, value: string) => void stored.set(key, value)
  }
}))

import { rememberPushDismissals, wasPushDismissed } from './push-dismissal-watermarks'

const push = (notificationId: string, notificationSeq: number) => ({
  hostFingerprint: 'host-fp-1',
  notificationId,
  notificationEpoch: 'epoch-1',
  notificationSeq
})

beforeEach(() => {
  stored.clear()
  readError = null
})

// Regression guard: transient storage read failure must not wipe saved 24h dismissal watermarks.
it('preserves saved dismissal watermarks when storage reads reject transiently', async () => {
  const saved = push('saved', 4)
  const duringError = push('during', 5)
  const afterRecovery = push('after', 6)
  await rememberPushDismissals([saved])
  const beforeError = stored.get(STORAGE_KEY)
  readError = new Error('SQLite busy')
  await expect(rememberPushDismissals([duringError])).resolves.toBeUndefined()
  expect(stored.get(STORAGE_KEY)).toBe(beforeError)
  expect(await wasPushDismissed(saved)).toBe(false)
  readError = null
  await rememberPushDismissals([afterRecovery])
  expect(await wasPushDismissed(saved)).toBe(true)
  expect(await wasPushDismissed(duringError)).toBe(false)
  expect(await wasPushDismissed(afterRecovery)).toBe(true)
})

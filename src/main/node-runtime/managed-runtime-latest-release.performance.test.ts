import { afterEach, expect, it, vi } from 'vitest'
import { followLatestRelease } from './managed-runtime-latest-release'

afterEach(() => void vi.useRealTimers())

// Guards #87827: a copy too old for a model asked the release server again seconds after another
// caller's lookup, also one that was running or had failed.
it('looks a release up again for a model only five minutes after the last lookup began', async () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  let lookups = 0
  let settle = (_ok: boolean): void => {}
  const release = followLatestRelease(() => {
    lookups += 1
    return new Promise((resolve, reject) => {
      settle = (ok) => (ok ? resolve(null) : reject(new Error('offline')))
    })
  })
  const useForModel = () => release.invalidatePin(5 * 60_000) && void release.refreshPin()

  const other = release.refreshPin()
  useForModel()
  expect(lookups).toBe(1)

  settle(false)
  await expect(other).rejects.toThrow('offline')
  vi.setSystemTime(1_800_000_000_000 + 299_999)
  useForModel()
  expect(lookups).toBe(1)

  vi.setSystemTime(1_800_000_000_000 + 300_000)
  useForModel()
  useForModel()
  expect(lookups).toBe(2)
  settle(true)
})

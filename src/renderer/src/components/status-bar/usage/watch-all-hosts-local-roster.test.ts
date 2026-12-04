// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { watchAllHostsLocalRoster } from './watch-all-hosts-local-roster'

const empty = () => ({ accounts: [], activeAccountId: null })
const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('clears the deadline and suppresses late results when disposed', async () => {
  vi.useFakeTimers()
  const pending = deferred<ReturnType<typeof empty>>()
  Object.assign(window, {
    api: {
      claudeAccounts: { list: vi.fn().mockReturnValue(pending.promise) },
      codexAccounts: { list: vi.fn().mockResolvedValue(empty()) }
    }
  })
  const onUnavailable = vi.fn()
  const onSnapshot = vi.fn()
  const watcher = watchAllHostsLocalRoster({ onSnapshot, onUnavailable })
  watcher.close()
  expect(vi.getTimerCount()).toBe(0)
  pending.resolve(empty())
  await vi.advanceTimersByTimeAsync(16_000)
  expect(onUnavailable).not.toHaveBeenCalled()
  expect(onSnapshot).not.toHaveBeenCalled()
})

it('delivers a partial failure and clears the deadline after the providers settle', async () => {
  vi.useFakeTimers()
  Object.assign(window, {
    api: {
      claudeAccounts: { list: vi.fn().mockRejectedValue(new Error('failed')) },
      codexAccounts: { list: vi.fn().mockResolvedValue(empty()) }
    }
  })
  const onUnavailable = vi.fn()
  const onSnapshot = vi.fn()
  const watcher = watchAllHostsLocalRoster({ onSnapshot, onUnavailable })
  await vi.advanceTimersByTimeAsync(0)
  expect(onSnapshot).toHaveBeenCalledOnce()
  expect(onSnapshot.mock.calls[0][0].failedProviders).toEqual(['claude'])
  await vi.advanceTimersByTimeAsync(15_000)
  expect(onUnavailable).not.toHaveBeenCalled()
  watcher.close()
})

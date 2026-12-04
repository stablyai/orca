// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import {
  LOCAL_ACCOUNTS_READ_TIMEOUT_MS,
  watchProviderAccounts
} from './runtime-provider-accounts-client'

const empty = () => ({
  accounts: [],
  activeAccountId: null,
  activeAccountIdsByRuntime: { host: null, wsl: {} }
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('times out a hung provider and publishes the healthy provider as a partial roster', async () => {
  vi.useFakeTimers()
  let finish!: (value: ReturnType<typeof empty>) => void
  const pending = new Promise<ReturnType<typeof empty>>((resolve) => {
    finish = resolve
  })
  Object.assign(window, {
    api: {
      claudeAccounts: { list: vi.fn().mockReturnValue(pending) },
      codexAccounts: { list: vi.fn().mockResolvedValue(empty()) }
    }
  })
  const onSnapshot = vi.fn()
  const onError = vi.fn()
  const watcher = watchProviderAccounts({ kind: 'local' }, { onSnapshot, onError })
  await vi.advanceTimersByTimeAsync(15_000)
  expect(onSnapshot).toHaveBeenCalledTimes(1)
  expect(onSnapshot.mock.calls[0][0].failedProviders).toEqual(['claude'])
  expect(onError).toHaveBeenCalledTimes(1)
  finish(empty())
  await Promise.resolve()
  expect(onSnapshot).toHaveBeenCalledTimes(1)
  watcher.close()
})

it('does not publish a timeout or late provider result after close', async () => {
  vi.useFakeTimers()
  let finish!: (value: ReturnType<typeof empty>) => void
  const pending = new Promise<ReturnType<typeof empty>>((resolve) => {
    finish = resolve
  })
  Object.assign(window, {
    api: {
      claudeAccounts: { list: vi.fn().mockReturnValue(pending) },
      codexAccounts: { list: vi.fn().mockResolvedValue(empty()) }
    }
  })
  const onSnapshot = vi.fn()
  const onError = vi.fn()
  const watcher = watchProviderAccounts({ kind: 'local' }, { onSnapshot, onError })
  watcher.close()
  finish(empty())
  await vi.advanceTimersByTimeAsync(LOCAL_ACCOUNTS_READ_TIMEOUT_MS + 1)
  expect(onSnapshot).not.toHaveBeenCalled()
  expect(onError).not.toHaveBeenCalled()
})

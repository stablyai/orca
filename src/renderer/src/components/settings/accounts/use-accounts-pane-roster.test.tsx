// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAccountsPaneRoster } from './use-accounts-pane-roster'

it('accepts a local roster after a slow provider returns without a deadline', async () => {
  vi.useFakeTimers()
  let resolve!: (value: { accounts: never[]; activeAccountId: null }) => void
  const pending = new Promise<{ accounts: never[]; activeAccountId: null }>((done) => {
    resolve = done
  })
  Object.assign(window, {
    api: {
      claudeAccounts: { list: vi.fn().mockReturnValue(pending) },
      codexAccounts: { list: vi.fn().mockResolvedValue({ accounts: [], activeAccountId: null }) }
    }
  })
  const { result, unmount } = renderHook(() => useAccountsPaneRoster(null))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(16_000)
  })
  expect(result.current.codexAccountsLoaded).toBe(false)
  await act(async () => {
    resolve({ accounts: [], activeAccountId: null })
    await pending
  })
  expect(result.current.codexAccountsLoaded).toBe(true)
  unmount()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

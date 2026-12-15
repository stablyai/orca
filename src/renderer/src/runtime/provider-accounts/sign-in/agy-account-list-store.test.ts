// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const mockCallAntigravityAccounts = vi.hoisted(() => vi.fn())

vi.mock('./runtime-antigravity-accounts-client', () => ({
  callAntigravityAccounts: mockCallAntigravityAccounts
}))

vi.mock('@/components/settings/accounts/providers/use-agy-login-change', () => ({
  useAgyLoginChange: () => true
}))

import { useAgyAccountList } from './agy-account-list-store'

const HOST_TARGET: AntigravityAccountTarget = { runtime: 'host' }

function makeState(email: string): AntigravityAccountState {
  return {
    accounts: [
      {
        id: `id-${email}`,
        email,
        subject: email,
        authMethod: 'oauth-personal',
        createdAt: 1,
        updatedAt: 1
      }
    ],
    activeAccountId: `id-${email}`,
    selectedAccountId: `id-${email}`,
    currentAccount: { email, subject: email, authMethod: 'oauth-personal', identityKnown: true }
  }
}

const EMPTY_STATE: AntigravityAccountState = {
  accounts: [],
  activeAccountId: null,
  selectedAccountId: null,
  currentAccount: null
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  mockCallAntigravityAccounts.mockReset()
})

describe('agy-account-list-store', () => {
  it('retains last-known snapshot across unmount/remount within TTL and revalidates quietly', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-14T12:00:00Z'))
    const owner: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-retain' }
    const first = Promise.withResolvers<AntigravityAccountState>()
    const second = Promise.withResolvers<AntigravityAccountState>()
    mockCallAntigravityAccounts
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)

    const mounted = renderHook(() => useAgyAccountList(owner, HOST_TARGET, { follow: true }))
    expect(mounted.result.current.state).toBeNull()

    await act(async () => {
      first.resolve(makeState('alice@example.invalid'))
      await first.promise
    })
    expect(mounted.result.current.state?.accounts.map((a) => a.email)).toEqual([
      'alice@example.invalid'
    ])

    mounted.unmount()

    // Remount within TTL: cached state renders on frame 0 while background revalidation is in flight.
    vi.advanceTimersByTime(60_000)
    const remounted = renderHook(() => useAgyAccountList(owner, HOST_TARGET, { follow: true }))
    expect(remounted.result.current.state?.accounts.map((a) => a.email)).toEqual([
      'alice@example.invalid'
    ])

    // Fresh empty response after logout replaces cached snapshot immediately.
    await act(async () => {
      second.resolve(EMPTY_STATE)
      await second.promise
    })
    expect(remounted.result.current.state?.accounts).toEqual([])
    remounted.unmount()
  })

  it('expires unused snapshots after TTL and caps retained unused entries at 16', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-14T13:00:00Z'))

    // Fill 17 distinct unused hosts so host 0 is evicted by the 16-entry LRU cap.
    for (let i = 0; i < 17; i += 1) {
      const owner: RuntimeClientTarget = { kind: 'environment', environmentId: `env-cap-${i}` }
      const pending = Promise.withResolvers<AntigravityAccountState>()
      mockCallAntigravityAccounts.mockReturnValueOnce(pending.promise)
      const hook = renderHook(() => useAgyAccountList(owner, HOST_TARGET, { follow: true }))
      await act(async () => {
        pending.resolve(makeState(`user${i}@example.invalid`))
        await pending.promise
      })
      hook.unmount()
    }

    // Oldest unused entry (0) was evicted; newest (16) is still retained on frame 0.
    mockCallAntigravityAccounts.mockReturnValue(new Promise(() => {}))
    const evicted = renderHook(() =>
      useAgyAccountList({ kind: 'environment', environmentId: 'env-cap-0' }, HOST_TARGET, {
        follow: true
      })
    )
    expect(evicted.result.current.state).toBeNull()
    evicted.unmount()

    const kept = renderHook(() =>
      useAgyAccountList({ kind: 'environment', environmentId: 'env-cap-16' }, HOST_TARGET, {
        follow: true
      })
    )
    expect(kept.result.current.state?.accounts.map((a) => a.email)).toEqual([
      'user16@example.invalid'
    ])
    kept.unmount()

    // Advancing past the 5-minute TTL expires an unused entry (15 has no in-flight request).
    vi.advanceTimersByTime(5 * 60_000 + 1)
    const expired = renderHook(() =>
      useAgyAccountList({ kind: 'environment', environmentId: 'env-cap-15' }, HOST_TARGET, {
        follow: true
      })
    )
    expect(expired.result.current.state).toBeNull()
    expired.unmount()
  })
  it('a passive reader shows a list only while a follower holds it, and never an expired one', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-14T12:00:00Z'))
    const owner: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-passive' }
    const passive = renderHook(() => useAgyAccountList(owner, HOST_TARGET, { follow: false }))
    const pending = Promise.withResolvers<AntigravityAccountState>()
    mockCallAntigravityAccounts.mockReturnValueOnce(pending.promise)
    const follower = renderHook(() => useAgyAccountList(owner, HOST_TARGET, { follow: true }))
    // The follower leaves before its read answers; the passive reader then falls back.
    follower.unmount()
    await act(async () => {
      pending.resolve(makeState('old@example.invalid'))
      await pending.promise
    })
    expect(passive.result.current.state).toBeNull()

    // Past the reopen window, a new follower starts empty instead of showing the kept list.
    vi.advanceTimersByTime(5 * 60_000 + 1)
    mockCallAntigravityAccounts.mockReturnValue(new Promise(() => {}))
    const reopened = renderHook(() => useAgyAccountList(owner, HOST_TARGET, { follow: true }))
    expect(reopened.result.current.state).toBeNull()
    expect(passive.result.current.state).toBeNull()
  })
  it('reopening past the window shows no expired list while a revalidation is still pending', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-14T12:00:00Z'))
    const owner: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-pending' }
    const loaded = Promise.withResolvers<AntigravityAccountState>()
    mockCallAntigravityAccounts.mockReturnValueOnce(loaded.promise)
    const first = renderHook(() => useAgyAccountList(owner, HOST_TARGET, { follow: true }))
    await act(async () => {
      loaded.resolve(makeState('old@example.invalid'))
      await loaded.promise
    })
    // A second open starts a revalidation that never answers, then closes.
    first.unmount()
    mockCallAntigravityAccounts.mockReturnValue(new Promise(() => {}))
    renderHook(() => useAgyAccountList(owner, HOST_TARGET, { follow: true })).unmount()

    vi.advanceTimersByTime(5 * 60_000 + 1)
    const states: (AntigravityAccountState | null)[] = []
    renderHook(() => {
      const list = useAgyAccountList(owner, HOST_TARGET, { follow: true })
      states.push(list.state)
      return list
    })
    expect(states.every((state) => state === null)).toBe(true)
  })
})

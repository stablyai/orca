// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AntigravityAccountState } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

const mocks = vi.hoisted(() => {
  const rateLimits: {
    antigravityTarget: { runtime: string; wslDistro: string | null } | undefined
  } = { antigravityTarget: { runtime: 'host', wslDistro: null } }
  return {
    refreshProviderUsage: vi.fn().mockResolvedValue(undefined),
    requestWsl: vi.fn().mockResolvedValue(undefined),
    invalidateWsl: vi.fn(),
    callRuntimeRpc: vi.fn().mockResolvedValue({ rateLimits: {} }),
    isLiveDistro: vi.fn().mockReturnValue(false),
    clearWsl: vi.fn(),
    readHostTarget: vi.fn().mockResolvedValue({ reading: null, accounts: [] }),
    readListState: vi.fn().mockReturnValue(null),
    rateLimits
  }
})

vi.mock('@/store/actions', () => ({
  appStoreActions: { refreshProviderUsage: mocks.refreshProviderUsage }
}))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ rateLimits: mocks.rateLimits }) }
}))
vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: (_key: string, selector: (value: typeof mocks.rateLimits) => unknown) =>
    selector(mocks.rateLimits)
}))
vi.mock('@/components/status-bar/usage/use-wsl-antigravity-owner-usage', () => ({
  isAntigravityDistroTarget: mocks.isLiveDistro
}))
vi.mock('../../rpc/compatibility/runtime-capability-proof', () => ({
  assertRuntimeEnvironmentCapability: vi.fn().mockResolvedValue(undefined),
  runtimeEnvironmentSupportsCapability: vi.fn().mockResolvedValue(true)
}))
vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: mocks.callRuntimeRpc,
  callRuntimeRpcResponse: vi.fn()
}))
vi.mock('./agy-account-list-store', async (original) => {
  const actual = await original<typeof AgyAccountListStore>()
  return { ...actual, readAgyListState: mocks.readListState }
})
vi.mock('../observations/wsl-antigravity-owner-usage-store', () => ({
  requestWslAntigravityOwnerUsage: mocks.requestWsl,
  isWslAntigravitySwitchRetryPending: () => false,
  readWslAntigravityOwnerUsage: () => null,
  subscribeWslAntigravityOwnerUsage: () => () => undefined,
  wslAntigravityOwnerKey: (distro: string) => distro,
  invalidateWslAntigravityOwnerUsage: mocks.invalidateWsl,
  clearWslAntigravityCache: (distro: string | null | undefined, forceProbe = true) => {
    mocks.clearWsl(distro)
    const trimmed = distro?.trim()
    if (trimmed) {
      if (forceProbe === false) {
        mocks.invalidateWsl(trimmed, false)
      } else {
        mocks.invalidateWsl(trimmed)
      }
    }
  },
  updateWslAntigravityAccountDisplayName: vi.fn()
}))

import { act, renderHook } from '@testing-library/react'
import type * as AgyAccountListStore from './agy-account-list-store'
import {
  callAntigravityAccounts,
  selectAntigravityAccount
} from './runtime-antigravity-accounts-client'
import {
  isHostAntigravitySwitchRetryPending,
  readHostAntigravityTarget,
  refreshAntigravityUsage,
  refreshHostAfterAddCurrent,
  refreshHostAntigravityTarget,
  requestHostAntigravityTarget
} from './refresh-antigravity-usage'
import { refreshAgyAccountList } from './agy-account-list-store'
import { useAgyAccountList } from './use-agy-account-list'
import { useProviderSummaryUsage } from '@/components/settings/accounts/use-provider-summary-usage'

const LOCAL = { kind: 'local' } as const
const REMOTE = { kind: 'environment', environmentId: 'env-1' } as const
const HOST = { runtime: 'host' } as const
const WSL = { runtime: 'wsl', wslDistro: 'Ubuntu' } as const

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isLiveDistro.mockReturnValue(false)
  mocks.readListState.mockReturnValue(null)
  mocks.rateLimits.antigravityTarget = { runtime: 'host', wslDistro: null }
  Object.assign(window, {
    api: { rateLimits: { readAntigravityUsageForTarget: mocks.readHostTarget } }
  })
  mocks.callRuntimeRpc.mockResolvedValue({ accounts: [], resolvedWslDistro: 'Ubuntu' })
})

describe('refreshAntigravityUsage routing', () => {
  it.each([true, false])('recovers from a forced host failure (recovery: %s)', async (recovers) => {
    vi.useFakeTimers()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    const oldReading = { session: { usedPercent: 1 } }
    const freshReading = { session: { usedPercent: 9 } }
    mocks.readHostTarget.mockResolvedValueOnce({ reading: oldReading, accounts: [] })
    await act(async () => requestHostAntigravityTarget(true))
    const hook = renderHook(() =>
      useProviderSummaryUsage({ runtime: 'host', label: 'host' }, false, null)
    )
    expect(hook.result.current.antigravity.limits).toBe(oldReading)
    expect(hook.result.current.antigravity.hostUsageError).toBe(false)
    const forced = Promise.withResolvers<never>()
    mocks.readHostTarget.mockReturnValueOnce(forced.promise)
    mocks.readHostTarget.mockResolvedValue(null)
    if (recovers) {
      mocks.readHostTarget.mockResolvedValueOnce(null).mockResolvedValueOnce({
        reading: freshReading,
        accounts: []
      })
    }
    await act(async () => {
      refreshAntigravityUsage(LOCAL, HOST)
      await Promise.resolve()
    })
    expect(hook.result.current.antigravity.limits).toBeNull()
    expect(hook.result.current.antigravity.hostUsageError).toBe(false)
    await act(async () => {
      forced.reject(new Error('forced failed'))
      await Promise.resolve()
    })
    expect(logged).toHaveBeenCalledWith(
      'Failed to refresh host Antigravity usage:',
      expect.any(Error)
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    expect(hook.result.current.antigravity.limits).toBe(recovers ? freshReading : null)
    expect(hook.result.current.antigravity.accountUsage).toEqual([])
    expect(hook.result.current.antigravity.hostUsageError).toBe(!recovers)
    expect(mocks.readHostTarget).toHaveBeenCalledTimes(recovers ? 4 : 5)
    if (!recovers) {
      mocks.rateLimits.antigravityTarget = { runtime: 'host', wslDistro: null }
      hook.rerender()
      expect(hook.result.current.antigravity.hostUsageError).toBe(false)
      mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
      await act(async () => {
        hook.rerender()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000)
      })
      expect(hook.result.current.antigravity.hostUsageError).toBe(true)
      mocks.readHostTarget.mockResolvedValue({ reading: freshReading, accounts: [] })
      await act(async () => requestHostAntigravityTarget(true))
      expect(hook.result.current.antigravity.limits).toBe(freshReading)
      expect(hook.result.current.antigravity.hostUsageError).toBe(false)
    }
    hook.unmount()
    logged.mockRestore()
    vi.useRealTimers()
  })
  it('refreshes the global provider lane for a local host section', () => {
    refreshAntigravityUsage(LOCAL, HOST)
    expect(mocks.refreshProviderUsage).toHaveBeenCalledWith('antigravity')
    expect(mocks.requestWsl).not.toHaveBeenCalled()
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('does not dispatch quota from a stale snapshot after a failed list', () => {
    mocks.readListState.mockReturnValue({ resolvedWslDistro: 'Ubuntu' })
    refreshAntigravityUsage(LOCAL, { runtime: 'wsl', wslDistro: null }, null)
    expect(mocks.requestWsl).not.toHaveBeenCalled()
    expect(mocks.refreshProviderUsage).not.toHaveBeenCalled()
  })

  it('dispatches quota for the distro this list resolved, not the snapshot', () => {
    mocks.readListState.mockReturnValue({ resolvedWslDistro: 'Ubuntu' })
    const listedState: AntigravityAccountState = {
      accounts: [],
      activeAccountId: null,
      selectedAccountId: null,
      currentAccount: null,
      resolvedWslDistro: 'Debian'
    }
    refreshAntigravityUsage(LOCAL, { runtime: 'wsl', wslDistro: null }, listedState)
    expect(mocks.requestWsl).toHaveBeenCalledWith('Debian', true)
  })

  it('does not serve the pre-force passive result while the forced read is in flight', async () => {
    mocks.readHostTarget.mockResolvedValueOnce(null)
    await expect(requestHostAntigravityTarget(true)).rejects.toThrow()
    mocks.readHostTarget.mockClear()
    const passive = Promise.withResolvers<{ reading: unknown; accounts: unknown[] }>()
    const forced = Promise.withResolvers<{ reading: unknown; accounts: unknown[] }>()
    mocks.readHostTarget.mockReturnValueOnce(passive.promise).mockReturnValueOnce(forced.promise)
    const passiveRequest = requestHostAntigravityTarget(false)
    const forcedRequest = requestHostAntigravityTarget(true)
    passive.resolve({ reading: { session: { usedPercent: 1 } }, accounts: [] })
    await passiveRequest
    expect(readHostAntigravityTarget()).toBeNull()
    forced.resolve({ reading: { session: { usedPercent: 9 } }, accounts: [] })
    await forcedRequest
    expect(readHostAntigravityTarget()?.reading).toMatchObject({ session: { usedPercent: 9 } })
  })

  it('does not retain the pre-force entry when the forced read fails', async () => {
    mocks.readHostTarget.mockRejectedValueOnce(new Error('forced failed'))
    await expect(requestHostAntigravityTarget(true)).rejects.toThrow('forced failed')
    expect(readHostAntigravityTarget()).toBeNull()
  })

  it('coalesces concurrent forced callers into one forced read', async () => {
    mocks.readHostTarget.mockResolvedValueOnce(null)
    await expect(requestHostAntigravityTarget(true)).rejects.toThrow()
    mocks.readHostTarget.mockClear()
    const passive = Promise.withResolvers<{ reading: unknown; accounts: unknown[] }>()
    const forced = Promise.withResolvers<{ reading: unknown; accounts: unknown[] }>()
    mocks.readHostTarget.mockReturnValueOnce(passive.promise).mockReturnValueOnce(forced.promise)
    const passiveRequest = requestHostAntigravityTarget(false)
    const forcedA = requestHostAntigravityTarget(true)
    const forcedB = requestHostAntigravityTarget(true)
    passive.resolve({ reading: { session: { usedPercent: 1 } }, accounts: [] })
    await passiveRequest
    expect(mocks.readHostTarget).toHaveBeenCalledTimes(2)
    forced.resolve({ reading: { session: { usedPercent: 7 } }, accounts: [] })
    await Promise.all([forcedA, forcedB])
    expect(mocks.readHostTarget).toHaveBeenCalledTimes(2)
  })

  it('supersedes a pre-force in-flight host read with a fresh forced read', async () => {
    mocks.readHostTarget.mockResolvedValueOnce(null)
    await expect(requestHostAntigravityTarget(true)).rejects.toThrow()
    mocks.readHostTarget.mockClear()
    const first = Promise.withResolvers<{ reading: unknown; accounts: unknown[] }>()
    const freshReading = { session: { usedPercent: 9 } }
    mocks.readHostTarget
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ reading: freshReading, accounts: [] })
    const passive = requestHostAntigravityTarget(false)
    const forced = requestHostAntigravityTarget(true)
    expect(mocks.readHostTarget).toHaveBeenCalledTimes(1)
    first.resolve({ reading: { session: { usedPercent: 1 } }, accounts: [] })
    await passive
    await forced
    expect(mocks.readHostTarget).toHaveBeenCalledTimes(2)
    expect(mocks.readHostTarget).toHaveBeenLastCalledWith(
      { runtime: 'host', wslDistro: null },
      true
    )
    expect(readHostAntigravityTarget()?.reading).toBe(freshReading)
  })

  it('forces a host-targeted read for a host section when the live lane is WSL', async () => {
    mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    const reading = { session: { usedPercent: 5 } }
    mocks.readHostTarget.mockResolvedValue({ reading, accounts: [{ accountId: 'h1' }] })
    refreshAntigravityUsage(LOCAL, HOST)
    expect(mocks.readHostTarget).toHaveBeenCalledWith({ runtime: 'host', wslDistro: null }, true)
    expect(mocks.refreshProviderUsage).not.toHaveBeenCalled()
    const { readHostAntigravityTarget } = await import('./refresh-antigravity-usage')
    await vi.waitFor(() => expect(readHostAntigravityTarget()?.reading).toBe(reading))
  })

  it('routes an absent live target to the global lane like the summary hook', () => {
    mocks.rateLimits.antigravityTarget = undefined
    refreshAntigravityUsage(LOCAL, HOST)
    expect(mocks.refreshProviderUsage).toHaveBeenCalledWith('antigravity')
    expect(mocks.readHostTarget).not.toHaveBeenCalled()
  })

  it('forces the dedicated WSL distro lane for a local WSL section', () => {
    refreshAntigravityUsage(LOCAL, WSL)
    expect(mocks.requestWsl).toHaveBeenCalledWith('Ubuntu', true)
    expect(mocks.refreshProviderUsage).not.toHaveBeenCalled()
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('resolves a default-distro WSL section through the list snapshot', () => {
    mocks.readListState.mockReturnValue({ resolvedWslDistro: 'Ubuntu' })
    refreshAntigravityUsage(LOCAL, { runtime: 'wsl', wslDistro: null })
    expect(mocks.requestWsl).toHaveBeenCalledWith('Ubuntu', true)
    expect(mocks.refreshProviderUsage).not.toHaveBeenCalled()
  })

  it('never falls through to the global lane for an unresolved WSL section', () => {
    refreshAntigravityUsage(LOCAL, { runtime: 'wsl', wslDistro: null })
    expect(mocks.requestWsl).not.toHaveBeenCalled()
    expect(mocks.refreshProviderUsage).not.toHaveBeenCalled()
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('carries the concrete distro to the targeted read even when it is the live lane', () => {
    mocks.isLiveDistro.mockReturnValue(true)
    refreshAntigravityUsage(LOCAL, WSL)
    expect(mocks.requestWsl).toHaveBeenCalledWith('Ubuntu', true)
    expect(mocks.refreshProviderUsage).not.toHaveBeenCalled()
  })

  it('keeps a switched host read pending and hidden until a verified read lands', async () => {
    mocks.readHostTarget.mockResolvedValueOnce(null)
    await expect(requestHostAntigravityTarget(true)).rejects.toThrow()
    mocks.readHostTarget.mockClear()
    mocks.readHostTarget.mockResolvedValueOnce({
      reading: null,
      accounts: [],
      switched: true
    })
    await requestHostAntigravityTarget()
    const pending = readHostAntigravityTarget()
    expect(pending?.reading).toBeNull()
    expect(isHostAntigravitySwitchRetryPending(pending)).toBe(true)
    await requestHostAntigravityTarget()
    expect(mocks.readHostTarget).toHaveBeenCalledTimes(1)
    const verified = { session: { usedPercent: 9 } }
    mocks.readHostTarget.mockResolvedValueOnce({ reading: verified, accounts: [] })
    await requestHostAntigravityTarget(true)
    expect(readHostAntigravityTarget()?.reading).toBe(verified)
    expect(isHostAntigravitySwitchRetryPending(readHostAntigravityTarget())).toBe(false)
  })

  it('clears a pending switched entry when its retry fails and keeps the switch backoff', async () => {
    vi.useFakeTimers()
    try {
      // A verified read first resets any switch attempts earlier tests left behind.
      mocks.readHostTarget.mockResolvedValueOnce({ reading: null, accounts: [] })
      await requestHostAntigravityTarget(true)
      mocks.readHostTarget.mockResolvedValueOnce({
        reading: null,
        accounts: [],
        switched: true
      })
      await requestHostAntigravityTarget(true)
      expect(readHostAntigravityTarget()?.switchAttempts).toBe(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_100)
      })
      mocks.readHostTarget.mockRejectedValueOnce(new Error('retry failed'))
      await requestHostAntigravityTarget()
      // The failed retry must not strand the expired pending entry forever.
      expect(readHostAntigravityTarget()).toBeNull()
      mocks.readHostTarget.mockResolvedValueOnce({
        reading: null,
        accounts: [],
        switched: true
      })
      await requestHostAntigravityTarget()
      const pending = readHostAntigravityTarget()
      expect(pending?.switchAttempts).toBe(2)
      expect(pending!.expiresAt - Date.now()).toBeGreaterThan(5_100)
      // A null-result retry strands the pending entry the same way a rejection does.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_100)
      })
      mocks.readHostTarget.mockResolvedValueOnce(null)
      await requestHostAntigravityTarget()
      expect(readHostAntigravityTarget()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('surfaces a host usage error when a switched-entry retry keeps failing', async () => {
    vi.useFakeTimers()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
      mocks.readHostTarget.mockResolvedValue({ reading: null, accounts: [] })
      await act(async () => requestHostAntigravityTarget(true))
      mocks.readHostTarget.mockResolvedValueOnce({
        reading: null,
        accounts: [],
        switched: true
      })
      await act(async () => {
        await requestHostAntigravityTarget(true)
      })
      expect(isHostAntigravitySwitchRetryPending(readHostAntigravityTarget())).toBe(true)
      const hook = renderHook(() =>
        useProviderSummaryUsage({ runtime: 'host', label: 'host' }, false, null)
      )
      mocks.readHostTarget.mockRejectedValue(new Error('host read failed'))
      mocks.readHostTarget.mockClear()
      // Past the switch-retry expiry, plus the bounded settle-chain retries (250ms/1s/4s).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000)
      })
      expect(hook.result.current.antigravity.hostUsageError).toBe(true)
      expect(hook.result.current.antigravity.limits).toBeNull()
      const attempts = mocks.readHostTarget.mock.calls.length
      expect(attempts).toBeGreaterThan(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000)
      })
      expect(mocks.readHostTarget.mock.calls.length).toBe(attempts)
      hook.unmount()
    } finally {
      logged.mockRestore()
      vi.useRealTimers()
    }
  })

  it('refreshes the host entry after a saved AddCurrent on a WSL live lane', async () => {
    mocks.readHostTarget.mockResolvedValueOnce(null)
    await expect(requestHostAntigravityTarget(true)).rejects.toThrow()
    mocks.readHostTarget.mockClear()
    mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    const unsaved = { session: { usedPercent: 1 } }
    const saved = { session: { usedPercent: 9 } }
    mocks.readHostTarget.mockResolvedValueOnce({ reading: unsaved, accounts: [] })
    await requestHostAntigravityTarget(true)
    expect(readHostAntigravityTarget()?.reading).toBe(unsaved)
    mocks.readHostTarget.mockResolvedValueOnce({
      reading: saved,
      accounts: [{ accountId: 'a1' }]
    })
    expect(refreshHostAntigravityTarget()).toBe(true)
    await vi.waitFor(() => expect(readHostAntigravityTarget()?.reading).toBe(saved))
    expect(mocks.readHostTarget).toHaveBeenLastCalledWith(
      { runtime: 'host', wslDistro: null },
      true
    )
  })

  it('supersedes a pre-save forced host read after AddCurrent instead of joining it', async () => {
    mocks.readHostTarget.mockResolvedValueOnce(null)
    await expect(requestHostAntigravityTarget(true)).rejects.toThrow()
    mocks.readHostTarget.mockClear()
    mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    const preSave = Promise.withResolvers<{ reading: unknown; accounts: unknown[] }>()
    const unsaved = { session: { usedPercent: 1 } }
    const saved = { session: { usedPercent: 9 } }
    mocks.readHostTarget
      .mockReturnValueOnce(preSave.promise)
      .mockResolvedValueOnce({ reading: saved, accounts: [{ accountId: 'a1' }] })
    const inFlight = requestHostAntigravityTarget(true)
    refreshHostAfterAddCurrent('AddCurrent', LOCAL, HOST)
    preSave.resolve({ reading: unsaved, accounts: [] })
    await inFlight
    await vi.waitFor(() => expect(readHostAntigravityTarget()?.reading).toBe(saved))
    expect(readHostAntigravityTarget()?.accounts).toEqual([{ accountId: 'a1' }])
    expect(mocks.readHostTarget).toHaveBeenCalledTimes(2)
  })

  it('ignores non-AddCurrent and non-local-host saves in the post-save host refresh', () => {
    mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    refreshHostAfterAddCurrent('Remove', LOCAL, HOST)
    refreshHostAfterAddCurrent('AddCurrent', REMOTE, HOST)
    refreshHostAfterAddCurrent('AddCurrent', LOCAL, WSL)
    expect(mocks.readHostTarget).not.toHaveBeenCalled()
  })

  it('does not force a host read when the host is already the live lane', () => {
    expect(refreshHostAntigravityTarget()).toBe(false)
    expect(mocks.readHostTarget).not.toHaveBeenCalled()
  })

  it('keeps the explicit accounts.list refreshProvider path for a remote owner', () => {
    refreshAntigravityUsage(REMOTE, HOST)
    refreshAntigravityUsage(REMOTE, WSL)
    expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2)
    for (const call of mocks.callRuntimeRpc.mock.calls) {
      expect(call[1]).toBe('accounts.list')
      expect(call[2]).toMatchObject({ refreshUsage: true, refreshProvider: 'antigravity' })
    }
    expect(mocks.refreshProviderUsage).not.toHaveBeenCalled()
    expect(mocks.requestWsl).not.toHaveBeenCalled()
  })

  it('never saves an account while refreshing any lane', () => {
    refreshAntigravityUsage(LOCAL, HOST)
    refreshAntigravityUsage(LOCAL, WSL)
    refreshAntigravityUsage(REMOTE, WSL)
    const methods = mocks.callRuntimeRpc.mock.calls.map((call) => call[1])
    expect(methods.every((method) => method === 'accounts.list')).toBe(true)
    expect(mocks.refreshProviderUsage.mock.calls.flat()).not.toContain('AddCurrent')
    expect(mocks.requestWsl.mock.calls.flat()).not.toContain('AddCurrent')
  })
})

describe('callAntigravityAccounts WSL cache invalidation', () => {
  const listed: AntigravityAccountState = {
    accounts: [],
    activeAccountId: null,
    selectedAccountId: null,
    currentAccount: null,
    resolvedWslDistro: 'Ubuntu'
  }

  it('invalidates the distro cache after a section List', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(listed)
    await callAntigravityAccounts(LOCAL, WSL, 'List', undefined, { invalidateWslCache: true })
    expect(mocks.invalidateWsl).toHaveBeenCalledWith('Ubuntu')
  })

  it('scopes a flagged starter List on a default distro to the resolved distro only', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(listed)
    await callAntigravityAccounts(LOCAL, { runtime: 'wsl', wslDistro: null }, 'List', undefined, {
      invalidateWslCache: true
    })
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu']])
  })

  it('does not fan out to every distro when a flagged starter List cannot resolve its distro', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ ...listed, resolvedWslDistro: undefined })
    await callAntigravityAccounts(LOCAL, { runtime: 'wsl', wslDistro: null }, 'List', undefined, {
      invalidateWslCache: true
    })
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
  })

  it('scopes a mutation on a default distro to the resolved distro only', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(listed)
    await callAntigravityAccounts(LOCAL, { runtime: 'wsl', wslDistro: null }, 'AddCurrent')
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu']])
  })

  it('clears nothing for a mutation whose distro stays unresolved', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ ...listed, resolvedWslDistro: undefined })
    await callAntigravityAccounts(LOCAL, { runtime: 'wsl', wslDistro: null }, 'AddCurrent')
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
  })

  it('refuses select when the default distro cannot be resolved', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ ...listed, resolvedWslDistro: undefined })
    await expect(
      selectAntigravityAccount(LOCAL, { runtime: 'wsl', wslDistro: null }, 'acc-1', 'ask')
    ).rejects.toThrow('could not determine')
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
  })

  it('clears nothing when select fails on an unresolved default distro', async () => {
    mocks.callRuntimeRpc.mockRejectedValue(new Error('select failed'))
    await expect(
      selectAntigravityAccount(LOCAL, { runtime: 'wsl', wslDistro: null }, 'acc-1', 'ask')
    ).rejects.toThrow('select failed')
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
  })

  it('clears only the trimmed resolved distro after select', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ ...listed, resolvedWslDistro: ' Ubuntu ' })
    await selectAntigravityAccount(LOCAL, { runtime: 'wsl', wslDistro: null }, 'acc-1', 'ask')
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu']])
  })

  it('pins a default select to the preflight distro and invalidates it after a partial failure', async () => {
    mocks.readListState.mockReturnValue({ resolvedWslDistro: 'Old' })
    mocks.callRuntimeRpc
      .mockResolvedValueOnce({ ...listed, resolvedWslDistro: 'Ubuntu' })
      .mockRejectedValueOnce(new Error('select failed'))
    await expect(
      selectAntigravityAccount(LOCAL, { runtime: 'wsl', wslDistro: null }, 'acc-1', 'ask')
    ).rejects.toThrow('select failed')
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu']])
    expect(mocks.callRuntimeRpc.mock.calls[1]?.[2]).toMatchObject({
      target: { runtime: 'wsl', wslDistro: 'Ubuntu' }
    })
  })

  it('does not clear the local WSL cache for a remote-owner select', async () => {
    mocks.readListState.mockReturnValue({ resolvedWslDistro: 'Ubuntu' })
    mocks.callRuntimeRpc.mockResolvedValue(listed)
    await selectAntigravityAccount(REMOTE, WSL, 'acc-1', 'ask')
    expect(mocks.clearWsl).not.toHaveBeenCalled()
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
  })

  it('clears only the target distro when select fails after a resolved target', async () => {
    mocks.callRuntimeRpc.mockRejectedValue(new Error('select failed'))
    await expect(selectAntigravityAccount(LOCAL, WSL, 'acc-1', 'ask')).rejects.toThrow(
      'select failed'
    )
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu']])
  })

  it('falls through a blank target distro to the host-resolved distro on List', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(listed)
    await callAntigravityAccounts(LOCAL, { runtime: 'wsl', wslDistro: '  ' }, 'List', undefined, {
      invalidateWslCache: true
    })
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu']])
  })

  it('falls through a blank target distro to the host-resolved distro on mutations', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(listed)
    await callAntigravityAccounts(LOCAL, { runtime: 'wsl', wslDistro: ' ' }, 'AddCurrent')
    await callAntigravityAccounts(LOCAL, { runtime: 'wsl', wslDistro: '' }, 'Remove', 'acc-1')
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu'], ['Ubuntu']])
  })

  it('clears nothing when both target and host distro are blank on List', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ ...listed, resolvedWslDistro: ' ' })
    await callAntigravityAccounts(LOCAL, { runtime: 'wsl', wslDistro: '  ' }, 'List', undefined, {
      invalidateWslCache: true
    })
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
  })

  it('falls through a blank select target to the host-resolved distro', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(listed)
    await selectAntigravityAccount(LOCAL, { runtime: 'wsl', wslDistro: ' ' }, 'acc-1', 'ask')
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu']])
  })

  it('drops the distro cache without forcing a probe for a background List', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(listed)
    await callAntigravityAccounts(LOCAL, WSL, 'List', undefined, { dropWslCache: true })
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu', false]])
  })

  it('prefers forced invalidation over drop when both flags are set', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(listed)
    await callAntigravityAccounts(LOCAL, WSL, 'List', undefined, {
      invalidateWslCache: true,
      dropWslCache: true
    })
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu']])
  })

  it('does not invalidate the distro cache for a plain full List', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(listed)
    await callAntigravityAccounts(LOCAL, WSL, 'List')
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
  })

  it('does not invalidate the distro cache for a usage-menu List', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(listed)
    await callAntigravityAccounts(LOCAL, WSL, 'List', undefined, { usageMenu: true })
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
  })

  it('does not invalidate any WSL cache for a local host List', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(listed)
    await callAntigravityAccounts(LOCAL, HOST, 'List')
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
  })
})

describe('refreshAgyAccountList coalesced invalidation', () => {
  const listed: AntigravityAccountState = {
    accounts: [],
    activeAccountId: null,
    selectedAccountId: null,
    currentAccount: null,
    resolvedWslDistro: 'Ubuntu'
  }

  it('invalidates once when a section caller joins a flagless in-flight List', async () => {
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise)
    const joined = refreshAgyAccountList(LOCAL, WSL, {})
    const section = refreshAgyAccountList(LOCAL, WSL, { fresh: true, invalidateWslCache: true })
    first.resolve(listed)
    await Promise.all([joined, section])
    expect(mocks.invalidateWsl).toHaveBeenCalledTimes(1)
    expect(mocks.invalidateWsl).toHaveBeenCalledWith('Ubuntu')
  })

  it('settles a fresh joiner on the queued rerun, not the joined read', async () => {
    const hook = renderHook(() => useAgyAccountList(LOCAL, WSL, { follow: false }))
    const first = Promise.withResolvers<AntigravityAccountState>()
    const second = Promise.withResolvers<AntigravityAccountState>()
    const rerunListed = { ...listed, resolvedWslDistro: 'Debian' }
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const passive = refreshAgyAccountList(LOCAL, WSL, {})
    await Promise.resolve()
    let joinedSettled = false
    const joined = refreshAgyAccountList(LOCAL, WSL, { fresh: true }).then((state) => {
      joinedSettled = true
      return state
    })
    first.resolve(listed)
    await Promise.all([passive, Promise.resolve(), Promise.resolve()])
    expect(joinedSettled).toBe(false)
    second.resolve(rerunListed)
    await expect(joined).resolves.toMatchObject({ resolvedWslDistro: 'Debian' })
    hook.unmount()
  })

  it('settles a fresh joiner on the rerun when the first read fails', async () => {
    const hook = renderHook(() => useAgyAccountList(LOCAL, WSL, { follow: false }))
    const first = Promise.withResolvers<AntigravityAccountState>()
    const second = Promise.withResolvers<AntigravityAccountState>()
    const rerunListed = { ...listed, resolvedWslDistro: 'Debian' }
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const passive = refreshAgyAccountList(LOCAL, WSL, {})
    await Promise.resolve()
    const joined = refreshAgyAccountList(LOCAL, WSL, { fresh: true })
    first.reject(new Error('list failed'))
    await passive
    second.resolve(rerunListed)
    await expect(joined).resolves.toMatchObject({ resolvedWslDistro: 'Debian' })
    hook.unmount()
  })

  it('invalidates exactly once when a flagged read queues a rerun', async () => {
    const hook = renderHook(() => useAgyAccountList(LOCAL, WSL, { follow: false }))
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise).mockResolvedValue(listed)
    const started = refreshAgyAccountList(LOCAL, WSL, { invalidateWslCache: true })
    await Promise.resolve()
    const joined = refreshAgyAccountList(LOCAL, WSL, { fresh: true, invalidateWslCache: true })
    first.resolve(listed)
    await Promise.all([started, joined])
    await vi.waitFor(() => expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2))
    expect(mocks.invalidateWsl).toHaveBeenCalledTimes(1)
    expect(mocks.invalidateWsl).toHaveBeenCalledWith('Ubuntu')
    hook.unmount()
  })

  it('keeps a joined flag through a failed first read when the queued rerun succeeds', async () => {
    const hook = renderHook(() => useAgyAccountList(LOCAL, WSL, { follow: false }))
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise).mockResolvedValue(listed)
    const started = refreshAgyAccountList(LOCAL, WSL, {})
    await Promise.resolve()
    const joined = refreshAgyAccountList(LOCAL, WSL, { fresh: true, invalidateWslCache: true })
    first.reject(new Error('list failed'))
    await Promise.all([started, joined])
    await vi.waitFor(() => expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(mocks.invalidateWsl).toHaveBeenCalledTimes(1))
    expect(mocks.invalidateWsl).toHaveBeenCalledWith('Ubuntu')
    hook.unmount()
  })

  it('carries a failed flagged starter into a flagless joiner rerun', async () => {
    const hook = renderHook(() => useAgyAccountList(LOCAL, WSL, { follow: false }))
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise).mockResolvedValue(listed)
    const started = refreshAgyAccountList(LOCAL, WSL, { invalidateWslCache: true })
    await Promise.resolve()
    const joined = refreshAgyAccountList(LOCAL, WSL, { fresh: true })
    first.reject(new Error('list failed'))
    await Promise.all([started, joined])
    await vi.waitFor(() => expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(mocks.invalidateWsl).toHaveBeenCalledTimes(1))
    expect(mocks.invalidateWsl).toHaveBeenCalledWith('Ubuntu')
    hook.unmount()
  })

  it('keeps a flagged joiner through a failed flagged starter when the rerun succeeds', async () => {
    const hook = renderHook(() => useAgyAccountList(LOCAL, WSL, { follow: false }))
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise).mockResolvedValue(listed)
    const started = refreshAgyAccountList(LOCAL, WSL, { invalidateWslCache: true })
    await Promise.resolve()
    const joined = refreshAgyAccountList(LOCAL, WSL, { fresh: true, invalidateWslCache: true })
    first.reject(new Error('list failed'))
    await Promise.all([started, joined])
    await vi.waitFor(() => expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(mocks.invalidateWsl).toHaveBeenCalledTimes(1))
    expect(mocks.invalidateWsl).toHaveBeenCalledWith('Ubuntu')
    hook.unmount()
  })

  it('does not invalidate when a flagged starter and its rerun both fail', async () => {
    const hook = renderHook(() => useAgyAccountList(LOCAL, WSL, { follow: false }))
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error('rerun failed'))
    const started = refreshAgyAccountList(LOCAL, WSL, { invalidateWslCache: true })
    await Promise.resolve()
    const joined = refreshAgyAccountList(LOCAL, WSL, { fresh: true, invalidateWslCache: true })
    first.reject(new Error('list failed'))
    await expect(Promise.all([started, joined])).resolves.toEqual([null, null])
    await vi.waitFor(() => expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2))
    await Promise.resolve()
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
    hook.unmount()
  })

  it('does not invalidate when the coalesced read fails', async () => {
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise)
    const joined = refreshAgyAccountList(LOCAL, WSL, {})
    const section = refreshAgyAccountList(LOCAL, WSL, { fresh: true, invalidateWslCache: true })
    first.reject(new Error('list failed'))
    await Promise.all([joined, section])
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
  })

  it('never invalidates all distros when the default distro stays unresolved', async () => {
    const unresolved = { ...listed, resolvedWslDistro: undefined }
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise)
    const target = { runtime: 'wsl', wslDistro: null } as const
    const joined = refreshAgyAccountList(LOCAL, target, {})
    const section = refreshAgyAccountList(LOCAL, target, {
      fresh: true,
      invalidateWslCache: true
    })
    first.resolve(unresolved)
    await Promise.all([joined, section])
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
  })

  it('settles a fresh joiner on null when its failed read gets no rerun after unsubscribe', async () => {
    const hook = renderHook(() => useAgyAccountList(LOCAL, WSL, { follow: false }))
    mocks.callRuntimeRpc.mockResolvedValueOnce(listed)
    await refreshAgyAccountList(LOCAL, WSL, {})
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise)
    const passive = refreshAgyAccountList(LOCAL, WSL, {})
    await Promise.resolve()
    const joined = refreshAgyAccountList(LOCAL, WSL, { fresh: true })
    hook.unmount()
    first.reject(new Error('list failed'))
    await expect(passive).resolves.toBeNull()
    await expect(joined).resolves.toBeNull()
  })

  it('drops a joined background List without forcing a probe when no rerun starts', async () => {
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise)
    const started = refreshAgyAccountList(LOCAL, WSL, {})
    await Promise.resolve()
    const joined = refreshAgyAccountList(LOCAL, WSL, { fresh: true, dropWslCache: true })
    first.resolve(listed)
    await Promise.all([started, joined])
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu', false]])
  })

  it('carries a joined drop flag into the queued rerun without forcing a probe', async () => {
    const hook = renderHook(() => useAgyAccountList(LOCAL, WSL, { follow: false }))
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise).mockResolvedValue(listed)
    const started = refreshAgyAccountList(LOCAL, WSL, {})
    await Promise.resolve()
    const joined = refreshAgyAccountList(LOCAL, WSL, { fresh: true, dropWslCache: true })
    first.resolve(listed)
    await Promise.all([started, joined])
    await vi.waitFor(() => expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2))
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu', false]])
    hook.unmount()
  })

  it('does not drop after a flagged starter already forced invalidation on success', async () => {
    const hook = renderHook(() => useAgyAccountList(LOCAL, WSL, { follow: false }))
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise).mockResolvedValue(listed)
    const started = refreshAgyAccountList(LOCAL, WSL, { invalidateWslCache: true })
    await Promise.resolve()
    const joined = refreshAgyAccountList(LOCAL, WSL, { fresh: true, dropWslCache: true })
    first.resolve(listed)
    await Promise.all([started, joined])
    await vi.waitFor(() => expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2))
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu']])
    hook.unmount()
  })

  it('does not invalidate when coalesced joiners never request it', async () => {
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise)
    const joined = refreshAgyAccountList(LOCAL, WSL, {})
    const again = refreshAgyAccountList(LOCAL, WSL, { fresh: true })
    first.resolve(listed)
    await Promise.all([joined, again])
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
  })
})

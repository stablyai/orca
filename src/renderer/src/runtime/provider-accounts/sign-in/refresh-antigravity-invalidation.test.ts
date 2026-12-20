// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AntigravityAccountState } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

const mocks = vi.hoisted(() => {
  const rateLimits: {
    antigravityTarget: { runtime: string; wslDistro: string | null }
  } = {
    antigravityTarget: { runtime: 'host', wslDistro: null }
  }
  return {
    callRuntimeRpc: vi.fn().mockResolvedValue({ rateLimits: {} }),
    invalidateWsl: vi.fn(),
    clearWsl: vi.fn(),
    refreshProviderUsage: vi.fn().mockResolvedValue(undefined),
    readHostTarget: vi.fn().mockResolvedValue({ reading: null, accounts: [] }),
    rateLimits
  }
})

vi.mock('@/store/actions', () => ({
  appStoreActions: { refreshProviderUsage: mocks.refreshProviderUsage }
}))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ rateLimits: mocks.rateLimits }) }
}))

vi.mock('../../rpc/compatibility/runtime-capability-proof', () => ({
  assertRuntimeEnvironmentCapability: vi.fn().mockResolvedValue(undefined),
  runtimeEnvironmentSupportsCapability: vi.fn().mockResolvedValue(true)
}))
vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: mocks.callRuntimeRpc,
  callRuntimeRpcResponse: vi.fn()
}))
vi.mock('../observations/wsl-antigravity-owner-usage-store', () => ({
  requestWslAntigravityOwnerUsage: vi.fn().mockResolvedValue(undefined),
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

import { renderHook } from '@testing-library/react'
import {
  callAntigravityAccounts,
  reorderAntigravityAccounts
} from './runtime-antigravity-accounts-client'
import { applyAgyAccountList, refreshAgyAccountList } from './agy-account-list-store'
import { useAgyAccountList } from './use-agy-account-list'
import {
  readHostAntigravityTarget,
  recoverAfterFailedAntigravityAction,
  refreshHostAfterAddCurrent,
  requestHostAntigravityTarget,
  resolveAntigravityMutationTarget,
  resolvePinnedAntigravityTarget
} from './refresh-antigravity-usage'

const LOCAL = { kind: 'local' } as const
const HOST = { runtime: 'host' } as const
const listed: AntigravityAccountState = {
  accounts: [],
  activeAccountId: null,
  selectedAccountId: null,
  currentAccount: null,
  resolvedWslDistro: 'Ubuntu'
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.callRuntimeRpc.mockResolvedValue({ accounts: [], resolvedWslDistro: 'Ubuntu' })
  mocks.rateLimits.antigravityTarget = { runtime: 'host', wslDistro: null }
  Object.assign(window, {
    api: { rateLimits: { readAntigravityUsageForTarget: mocks.readHostTarget } }
  })
})

describe('WSL List invalidation concrete-distro pinning', () => {
  it('pins a flagged List invalidation to the concrete distro instead of the resolved one', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ ...listed, resolvedWslDistro: 'Ubuntu-B' })
    await callAntigravityAccounts(LOCAL, { runtime: 'wsl', wslDistro: null }, 'List', undefined, {
      invalidateWslCache: true,
      invalidateWslDistro: 'Ubuntu-A'
    })
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu-A']])
  })

  it('does not repeat a flagged List invalidation for a distro an earlier coalesced read already cleared', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(listed)
    await callAntigravityAccounts(LOCAL, { runtime: 'wsl', wslDistro: null }, 'List', undefined, {
      invalidateWslCache: true,
      invalidateConsumedDistro: 'Ubuntu'
    })
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
  })

  it('resolves a default select target and attempted distro from preflight, not the snapshot', async () => {
    applyAgyAccountList(
      LOCAL,
      { runtime: 'wsl', wslDistro: null },
      { ...listed, resolvedWslDistro: 'Old' }
    )
    mocks.callRuntimeRpc.mockResolvedValue(listed)
    await expect(
      resolveAntigravityMutationTarget(LOCAL, { runtime: 'wsl', wslDistro: null }, 'Old')
    ).resolves.toEqual({
      target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
      attemptedDistro: 'Ubuntu'
    })
  })

  it('propagates a select preflight that cannot resolve a distro instead of retrying unpinned', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ ...listed, resolvedWslDistro: undefined })
    await expect(
      resolveAntigravityMutationTarget(LOCAL, { runtime: 'wsl', wslDistro: null }, 'Old')
    ).rejects.toThrow('could not determine')
    expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(1)
  })

  it('does not force-invalidate the recovery distro after a failed select preflight', async () => {
    const target = { runtime: 'wsl', wslDistro: null } as const
    mocks.callRuntimeRpc
      .mockRejectedValueOnce(new Error('preflight failed'))
      .mockResolvedValue({ ...listed, resolvedWslDistro: 'Ubuntu-C' })
    await expect(resolveAntigravityMutationTarget(LOCAL, target, 'Old')).rejects.toThrow(
      'preflight failed'
    )
    await recoverAfterFailedAntigravityAction(
      'Select',
      (options) => refreshAgyAccountList(LOCAL, target, options),
      target,
      undefined
    )
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
    expect(mocks.callRuntimeRpc.mock.calls.map((call) => call[1])).toEqual([
      'accounts.antigravityList',
      'accounts.antigravityList'
    ])
  })

  it('resolves a mutation target from the preflight B instead of the snapshot A', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ ...listed, resolvedWslDistro: 'Ubuntu-B' })
    await expect(
      resolveAntigravityMutationTarget(LOCAL, { runtime: 'wsl', wslDistro: null }, 'Ubuntu-A')
    ).resolves.toEqual({
      target: { runtime: 'wsl', wslDistro: 'Ubuntu-B' },
      attemptedDistro: 'Ubuntu-B'
    })
  })

  it('does not preflight an already-pinned mutation target', async () => {
    const attempt = { distro: 'Ubuntu-Pinned' }
    await expect(
      resolvePinnedAntigravityTarget(LOCAL, { runtime: 'wsl', wslDistro: 'Ubuntu-Pinned' }, attempt)
    ).resolves.toEqual({ runtime: 'wsl', wslDistro: 'Ubuntu-Pinned' })
    expect(attempt.distro).toBe('Ubuntu-Pinned')
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('sends a failed Remove and its recovery to the preflight B, never A or recovery C', async () => {
    const target = { runtime: 'wsl', wslDistro: null } as const
    mocks.callRuntimeRpc
      .mockResolvedValueOnce({ ...listed, resolvedWslDistro: 'Ubuntu-B' })
      .mockRejectedValueOnce(new Error('remove failed'))
      .mockResolvedValueOnce({ ...listed, resolvedWslDistro: 'Ubuntu-C' })
    const attempt = { distro: 'Ubuntu-A' }
    const pinned = await resolvePinnedAntigravityTarget(LOCAL, target, attempt)
    await expect(callAntigravityAccounts(LOCAL, pinned, 'Remove', 'a1')).rejects.toThrow(
      'remove failed'
    )
    await recoverAfterFailedAntigravityAction(
      'Remove',
      (options) => refreshAgyAccountList(LOCAL, target, options),
      target,
      attempt.distro
    )
    expect(mocks.callRuntimeRpc.mock.calls[1]?.[2]).toEqual({
      target: { runtime: 'wsl', wslDistro: 'Ubuntu-B' },
      accountId: 'a1'
    })
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu-B']])
    expect(mocks.callRuntimeRpc.mock.calls.map((call) => call[1])).toEqual([
      'accounts.antigravityList',
      'accounts.antigravityRemove',
      'accounts.antigravityList'
    ])
  })

  it('sends a failed AddCurrent and its recovery to the preflight B, never A or recovery C', async () => {
    const target = { runtime: 'wsl', wslDistro: null } as const
    mocks.callRuntimeRpc
      .mockResolvedValueOnce({ ...listed, resolvedWslDistro: 'Ubuntu-B' })
      .mockRejectedValueOnce(new Error('add failed'))
      .mockResolvedValueOnce({ ...listed, resolvedWslDistro: 'Ubuntu-C' })
    const attempt = { distro: 'Ubuntu-A' }
    const pinned = await resolvePinnedAntigravityTarget(LOCAL, target, attempt)
    await expect(callAntigravityAccounts(LOCAL, pinned, 'AddCurrent')).rejects.toThrow('add failed')
    await recoverAfterFailedAntigravityAction(
      'AddCurrent',
      (options) => refreshAgyAccountList(LOCAL, target, options),
      target,
      attempt.distro
    )
    expect(mocks.callRuntimeRpc.mock.calls[1]?.[2]).toEqual({
      runtime: 'wsl',
      wslDistro: 'Ubuntu-B'
    })
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu-B']])
    expect(mocks.callRuntimeRpc.mock.calls.map((call) => call[1])).toEqual([
      'accounts.antigravityList',
      'accounts.antigravityAddCurrent',
      'accounts.antigravityList'
    ])
  })

  it('sends a failed Reorder and its recovery to the preflight B, never A or recovery C', async () => {
    const target = { runtime: 'wsl', wslDistro: null } as const
    mocks.callRuntimeRpc
      .mockResolvedValueOnce({ ...listed, resolvedWslDistro: 'Ubuntu-B' })
      .mockRejectedValueOnce(new Error('reorder failed'))
      .mockResolvedValueOnce({ ...listed, resolvedWslDistro: 'Ubuntu-C' })
    const attempt = { distro: 'Ubuntu-A' }
    const pinned = await resolvePinnedAntigravityTarget(LOCAL, target, attempt)
    await expect(reorderAntigravityAccounts(LOCAL, pinned, ['a2', 'a1'])).rejects.toThrow(
      'reorder failed'
    )
    await recoverAfterFailedAntigravityAction(
      'Reorder',
      (options) => refreshAgyAccountList(LOCAL, target, options),
      target,
      attempt.distro
    )
    expect(mocks.callRuntimeRpc.mock.calls[1]?.[3]?.paramsForStatus(null)).toEqual({
      target: { runtime: 'wsl', wslDistro: 'Ubuntu-B' },
      accountIds: ['a2', 'a1']
    })
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu-B']])
    expect(mocks.callRuntimeRpc.mock.calls.map((call) => call[1])).toEqual([
      'accounts.antigravityList',
      'accounts.antigravityReorder',
      'accounts.antigravityList'
    ])
  })

  it('propagates a mutation preflight that cannot resolve a distro instead of dispatching unpinned', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ ...listed, resolvedWslDistro: undefined })
    await expect(
      resolveAntigravityMutationTarget(LOCAL, { runtime: 'wsl', wslDistro: null }, 'Ubuntu-A')
    ).rejects.toThrow('could not determine')
    expect(mocks.callRuntimeRpc.mock.calls.map((call) => call[1])).toEqual([
      'accounts.antigravityList'
    ])
  })

  it('does not force-invalidate the recovery distro after a failed mutation preflight', async () => {
    const target = { runtime: 'wsl', wslDistro: null } as const
    mocks.callRuntimeRpc
      .mockRejectedValueOnce(new Error('preflight failed'))
      .mockResolvedValue({ ...listed, resolvedWslDistro: 'Ubuntu-C' })
    const attempt = { distro: 'Ubuntu-A' }
    await expect(resolvePinnedAntigravityTarget(LOCAL, target, attempt)).rejects.toThrow(
      'preflight failed'
    )
    expect(attempt.distro).toBeUndefined()
    await recoverAfterFailedAntigravityAction(
      'Remove',
      (options) => refreshAgyAccountList(LOCAL, target, options),
      target,
      attempt.distro
    )
    expect(mocks.invalidateWsl).not.toHaveBeenCalled()
    expect(mocks.callRuntimeRpc.mock.calls.map((call) => call[1])).toEqual([
      'accounts.antigravityList',
      'accounts.antigravityList'
    ])
  })

  it('clears the targeted WSL cache after a reorder on a default distro', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ ...listed, resolvedWslDistro: 'Ubuntu-C' })
    await reorderAntigravityAccounts(LOCAL, { runtime: 'wsl', wslDistro: null }, ['a2', 'a1'])
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu-C']])
  })

  it('pins recovery to the attempted distro B when the recovery List resolves C', async () => {
    const target = { runtime: 'wsl', wslDistro: null } as const
    mocks.callRuntimeRpc.mockResolvedValue({ ...listed, resolvedWslDistro: 'Ubuntu-C' })
    await recoverAfterFailedAntigravityAction(
      'Select',
      (options) => refreshAgyAccountList(LOCAL, target, options),
      target,
      'Ubuntu-B'
    )
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu-B']])
  })
})

describe('refreshAgyAccountList coalesced invalidation by distro', () => {
  it('re-applies a queued joiner invalidation when the rerun resolves a new distro', async () => {
    const target = { runtime: 'wsl', wslDistro: null } as const
    const hook = renderHook(() => useAgyAccountList(LOCAL, target, { follow: false }))
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ ...listed, resolvedWslDistro: 'Debian' })
    const started = refreshAgyAccountList(LOCAL, target, { invalidateWslCache: true })
    await Promise.resolve()
    const joined = refreshAgyAccountList(LOCAL, target, {
      fresh: true,
      invalidateWslCache: true
    })
    first.resolve(listed)
    await Promise.all([started, joined])
    await vi.waitFor(() => expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(mocks.invalidateWsl.mock.calls).toContainEqual(['Debian']))
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu'], ['Debian']])
    hook.unmount()
  })

  it('carries a queued joiner drop into a rerun that resolves a new distro', async () => {
    const target = { runtime: 'wsl', wslDistro: null } as const
    const hook = renderHook(() => useAgyAccountList(LOCAL, target, { follow: false }))
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ ...listed, resolvedWslDistro: 'Debian' })
    const started = refreshAgyAccountList(LOCAL, target, { invalidateWslCache: true })
    await Promise.resolve()
    const joined = refreshAgyAccountList(LOCAL, target, { fresh: true, dropWslCache: true })
    first.resolve(listed)
    await Promise.all([started, joined])
    await vi.waitFor(() => expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(mocks.invalidateWsl.mock.calls).toContainEqual(['Debian', false]))
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu'], ['Debian', false]])
    hook.unmount()
  })

  it('pins a joined recovery invalidation to the attempted distro, not the resolved one', async () => {
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise)
    const target = { runtime: 'wsl', wslDistro: null } as const
    const started = refreshAgyAccountList(LOCAL, target, {})
    const joined = refreshAgyAccountList(LOCAL, target, {
      fresh: true,
      invalidateWslCache: true,
      invalidateWslDistro: 'Ubuntu-A'
    })
    first.resolve({ ...listed, resolvedWslDistro: 'Ubuntu-B' })
    await Promise.all([started, joined])
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu-A']])
  })

  it('pins a flagged starter invalidation to the attempted distro, not the resolved one', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ ...listed, resolvedWslDistro: 'Ubuntu-B' })
    const target = { runtime: 'wsl', wslDistro: null } as const
    await refreshAgyAccountList(LOCAL, target, {
      invalidateWslCache: true,
      invalidateWslDistro: 'Ubuntu-A'
    })
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu-A']])
  })

  it('keeps every joined pinned distro instead of only the last one', async () => {
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc.mockReturnValueOnce(first.promise)
    const target = { runtime: 'wsl', wslDistro: null } as const
    const started = refreshAgyAccountList(LOCAL, target, {})
    const joinedA = refreshAgyAccountList(LOCAL, target, {
      fresh: true,
      invalidateWslCache: true,
      invalidateWslDistro: 'Ubuntu-A'
    })
    const joinedB = refreshAgyAccountList(LOCAL, target, {
      fresh: true,
      invalidateWslCache: true,
      invalidateWslDistro: 'Ubuntu-B'
    })
    first.resolve({ ...listed, resolvedWslDistro: 'Ubuntu-C' })
    await Promise.all([started, joinedA, joinedB])
    expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu-A'], ['Ubuntu-B']])
  })

  it('carries every joined pinned distro through a queued rerun', async () => {
    const target = { runtime: 'wsl', wslDistro: null } as const
    const hook = renderHook(() => useAgyAccountList(LOCAL, target, { follow: false }))
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ ...listed, resolvedWslDistro: 'Debian' })
    const started = refreshAgyAccountList(LOCAL, target, {})
    await Promise.resolve()
    const joinedA = refreshAgyAccountList(LOCAL, target, {
      fresh: true,
      invalidateWslCache: true,
      invalidateWslDistro: 'Ubuntu-A'
    })
    const joinedB = refreshAgyAccountList(LOCAL, target, {
      fresh: true,
      invalidateWslCache: true,
      invalidateWslDistro: 'Ubuntu-B'
    })
    first.resolve({ ...listed, resolvedWslDistro: 'Ubuntu-C' })
    await Promise.all([started, joinedA, joinedB])
    await vi.waitFor(() => expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2))
    await vi.waitFor(() =>
      expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu-A'], ['Ubuntu-B']])
    )
    hook.unmount()
  })

  it('carries a queued joiner invalidation through a snapshot replacement', async () => {
    const target = { runtime: 'wsl', wslDistro: null } as const
    const hook = renderHook(() => useAgyAccountList(LOCAL, target, { follow: false }))
    const first = Promise.withResolvers<AntigravityAccountState>()
    mocks.callRuntimeRpc
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ ...listed, resolvedWslDistro: 'Ubuntu-C' })
    const started = refreshAgyAccountList(LOCAL, target, {})
    await Promise.resolve()
    const joined = refreshAgyAccountList(LOCAL, target, {
      fresh: true,
      invalidateWslCache: true,
      invalidateWslDistro: 'Ubuntu-A'
    })
    applyAgyAccountList(LOCAL, target, { ...listed, resolvedWslDistro: 'Ubuntu-B' })
    first.resolve({ ...listed, resolvedWslDistro: 'Ubuntu-B' })
    await Promise.all([started, joined])
    await vi.waitFor(() => expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(mocks.invalidateWsl.mock.calls).toEqual([['Ubuntu-A']]))
    hook.unmount()
  })

  it('starts the post-save host read after a failed pre-save forced read settles', async () => {
    mocks.readHostTarget.mockResolvedValueOnce(null)
    await expect(requestHostAntigravityTarget(true)).rejects.toThrow()
    mocks.readHostTarget.mockClear()
    mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    const preSave = Promise.withResolvers<{ reading: unknown; accounts: unknown[] }>()
    const saved = { session: { usedPercent: 9 } }
    mocks.readHostTarget
      .mockReturnValueOnce(preSave.promise)
      .mockResolvedValueOnce({ reading: saved, accounts: [{ accountId: 'a1' }] })
    const inFlight = requestHostAntigravityTarget(true)
    void inFlight.catch(() => undefined)
    refreshHostAfterAddCurrent('AddCurrent', LOCAL, HOST)
    preSave.reject(new Error('pre-save failed'))
    await expect(inFlight).rejects.toThrow('pre-save failed')
    await vi.waitFor(() => expect(readHostAntigravityTarget()?.reading).toBe(saved))
    expect(readHostAntigravityTarget()?.accounts).toEqual([{ accountId: 'a1' }])
    expect(mocks.readHostTarget).toHaveBeenCalledTimes(2)
  })
})

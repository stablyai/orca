// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AntigravityAccountState } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

const mocks = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn().mockResolvedValue({ rateLimits: {} }),
  invalidateWsl: vi.fn(),
  clearWsl: vi.fn()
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
import { callAntigravityAccounts } from './runtime-antigravity-accounts-client'
import { refreshAgyAccountList } from './agy-account-list-store'
import { useAgyAccountList } from './use-agy-account-list'

const LOCAL = { kind: 'local' } as const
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
})

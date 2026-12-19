// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { LocalAccountRuntime } from '@/lib/provider-accounts/account-runtime-label'

const mocks = vi.hoisted(() => ({
  rateLimits: {
    antigravity: null as ProviderRateLimits | null,
    antigravityTarget: { runtime: 'host', wslDistro: null } as {
      runtime: string
      wslDistro: string | null
    },
    antigravityAccounts: [] as unknown[],
    inactiveAntigravityReads: [],
    gemini: null,
    opencodeGo: null,
    opencodeGoApiKeyConfigured: false
  },
  listState: null as { resolvedWslDistro?: string } | null,
  wslEntry: null as unknown,
  isLiveDistro: vi.fn().mockReturnValue(false),
  requestWsl: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: (_key: string, selector: (rateLimits: typeof mocks.rateLimits) => unknown) =>
    selector(mocks.rateLimits)
}))
vi.mock('@/runtime/provider-accounts/sign-in/agy-account-list-store', () => ({
  useAgyAccountList: () => ({ state: mocks.listState })
}))
vi.mock('@/runtime/provider-accounts/observations/wsl-antigravity-owner-usage-store', () => ({
  subscribeWslAntigravityOwnerUsage: () => () => undefined,
  readWslAntigravityOwnerUsage: () => mocks.wslEntry,
  wslAntigravityOwnerKey: (distro: string) => distro.trim().toLowerCase(),
  requestWslAntigravityOwnerUsage: mocks.requestWsl
}))
vi.mock('@/components/status-bar/usage/use-wsl-antigravity-owner-usage', () => ({
  isAntigravityDistroTarget: mocks.isLiveDistro
}))

import { useProviderSummaryUsage } from './use-provider-summary-usage'

const HOST: LocalAccountRuntime = { runtime: 'host', label: 'host' }
const WSL: LocalAccountRuntime = { runtime: 'wsl', wslDistro: 'Ubuntu', label: 'WSL Ubuntu' }
const WSL_DEFAULT: LocalAccountRuntime = { runtime: 'wsl', wslDistro: null, label: 'WSL default' }

function reading(usedPercent: number): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'ok'
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.rateLimits.antigravity = reading(11)
  mocks.rateLimits.antigravityTarget = { runtime: 'host', wslDistro: null }
  mocks.rateLimits.antigravityAccounts = [{ accountId: 'global' }]
  mocks.listState = null
  mocks.wslEntry = null
  mocks.isLiveDistro.mockReturnValue(false)
})

describe('useProviderSummaryUsage antigravity lane', () => {
  it('reads the dedicated WSL distro lane for a WSL section', () => {
    const targeted = reading(42)
    const accounts = [{ accountId: 'wsl-acc' }]
    mocks.wslEntry = {
      usage: { kind: 'read', reading: targeted },
      accounts,
      expiresAt: 0,
      attempts: 0,
      errorStreak: 0
    }
    const { result } = renderHook(() => useProviderSummaryUsage(WSL, false, null))
    expect(result.current.antigravity.limits).toBe(targeted)
    expect(result.current.antigravity.accountUsage).toBe(accounts)
    expect(mocks.requestWsl).toHaveBeenCalledWith('Ubuntu')
  })

  it('reads the global lane when the WSL distro is the live lane', () => {
    mocks.isLiveDistro.mockReturnValue(true)
    mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    const { result } = renderHook(() => useProviderSummaryUsage(WSL, false, null))
    expect(result.current.antigravity.limits?.session?.usedPercent).toBe(11)
    expect(mocks.requestWsl).not.toHaveBeenCalled()
  })

  it('resolves a default-distro WSL section through the list snapshot', () => {
    const targeted = reading(63)
    mocks.listState = { resolvedWslDistro: 'Ubuntu' }
    mocks.wslEntry = {
      usage: { kind: 'read', reading: targeted },
      accounts: [],
      expiresAt: 0,
      attempts: 0,
      errorStreak: 0
    }
    const { result } = renderHook(() => useProviderSummaryUsage(WSL_DEFAULT, false, null))
    expect(result.current.antigravity.limits).toBe(targeted)
  })

  it('keeps the global lane for a host section', () => {
    const { result } = renderHook(() => useProviderSummaryUsage(HOST, false, null))
    expect(result.current.antigravity.limits?.session?.usedPercent).toBe(11)
    expect(result.current.antigravity.accountUsage).toEqual([{ accountId: 'global' }])
  })

  it('returns no limits while the targeted WSL lane is pending', () => {
    mocks.wslEntry = {
      usage: { kind: 'pending' },
      accounts: [],
      expiresAt: 0,
      attempts: 0,
      errorStreak: 0
    }
    const { result } = renderHook(() => useProviderSummaryUsage(WSL, false, null))
    expect(result.current.antigravity.limits).toBeNull()
    expect(result.current.antigravity.accountUsage).toEqual([])
  })
})

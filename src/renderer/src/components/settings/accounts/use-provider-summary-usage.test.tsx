// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import type * as WslAntigravityOwnerUsageStore from '@/runtime/provider-accounts/observations/wsl-antigravity-owner-usage-store'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { LocalAccountRuntime } from '@/lib/provider-accounts/account-runtime-label'

const mocks = vi.hoisted(() => ({
  rateLimits: {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mock widens these fields for per-test reassignment.
    antigravity: null as ProviderRateLimits | null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mock widens runtime to string for per-test reassignment.
    antigravityTarget: { runtime: 'host', wslDistro: null } as
      | {
          runtime: string
          wslDistro: string | null
        }
      | undefined,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mock widens the array for per-test reassignment.
    antigravityAccounts: [] as unknown[],
    inactiveAntigravityReads: [],
    gemini: null,
    opencodeGo: null,
    opencodeGoApiKeyConfigured: false
  },
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mock widens the field for per-test reassignment.
  listState: null as { resolvedWslDistro?: string } | null,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mock widens the slot for per-test entry fixtures.
  wslEntry: null as unknown,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mock widens the slot for per-test entry fixtures.
  hostEntry: null as unknown,
  requestWsl: vi.fn().mockResolvedValue(undefined),
  requestHost: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: (_key: string, selector: (rateLimits: typeof mocks.rateLimits) => unknown) =>
    selector(mocks.rateLimits)
}))
vi.mock('@/runtime/provider-accounts/sign-in/use-agy-account-list', () => ({
  useAgyAccountList: () => ({ state: mocks.listState })
}))
vi.mock(
  '@/runtime/provider-accounts/observations/wsl-antigravity-owner-usage-store',
  async (original) => {
    const actual = await original<typeof WslAntigravityOwnerUsageStore>()
    return {
      ...actual,
      subscribeWslAntigravityOwnerUsage: () => () => undefined,
      readWslAntigravityOwnerUsage: () => mocks.wslEntry,
      wslAntigravityOwnerKey: (distro: string) => distro.trim().toLowerCase(),
      requestWslAntigravityOwnerUsage: mocks.requestWsl
    }
  }
)
vi.mock('@/runtime/provider-accounts/sign-in/refresh-antigravity-usage', () => ({
  subscribeHostAntigravityTarget: () => () => undefined,
  readHostAntigravityTarget: () => mocks.hostEntry,
  requestHostAntigravityTarget: mocks.requestHost,
  isHostAntigravitySwitchRetryPending: (entry: { switchAttempts?: number } | null) =>
    Boolean(entry?.switchAttempts && entry.switchAttempts <= 4)
}))
import { useProviderSummaryUsage } from './use-provider-summary-usage'

const HOST: LocalAccountRuntime = { runtime: 'host', label: 'host' }
const WSL: LocalAccountRuntime = { runtime: 'wsl', wslDistro: 'Ubuntu', label: 'WSL Ubuntu' }
const WSL_DEFAULT: LocalAccountRuntime = { runtime: 'wsl', wslDistro: null, label: 'WSL default' }

function reading(
  usedPercent: number,
  usageMetadata?: ProviderRateLimits['usageMetadata']
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'ok',
    usageMetadata
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requestHost.mockResolvedValue(undefined)
  mocks.rateLimits.antigravity = reading(11)
  mocks.rateLimits.antigravityTarget = { runtime: 'host', wslDistro: null }
  mocks.rateLimits.antigravityAccounts = [{ accountId: 'global' }]
  mocks.listState = null
  mocks.wslEntry = null
  mocks.hostEntry = null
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
    mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    const { result } = renderHook(() => useProviderSummaryUsage(WSL, false, null))
    expect(result.current.antigravity.limits?.session?.usedPercent).toBe(11)
    expect(mocks.requestWsl).not.toHaveBeenCalled()
  })

  it('matches a null-default section against the concrete live default lane', () => {
    mocks.listState = { resolvedWslDistro: 'Ubuntu' }
    mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    const { result } = renderHook(() => useProviderSummaryUsage(WSL_DEFAULT, false, null))
    expect(result.current.antigravity.limits?.session?.usedPercent).toBe(11)
    expect(mocks.requestWsl).not.toHaveBeenCalled()
  })

  it('matches a named section against a live default lane by provenance', () => {
    mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: null }
    mocks.rateLimits.antigravity = reading(11, { authProvenance: 'wsl:Ubuntu:account:acc-1' })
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

  it('reads the host-targeted lane for a host section when the live lane is WSL', () => {
    const targeted = reading(37)
    const accounts = [{ accountId: 'host-acc' }]
    mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    mocks.hostEntry = { reading: targeted, accounts, expiresAt: 4_102_444_800_000 }
    const { result } = renderHook(() => useProviderSummaryUsage(HOST, false, null))
    expect(result.current.antigravity.limits).toBe(targeted)
    expect(result.current.antigravity.accountUsage).toBe(accounts)
    expect(mocks.requestHost).toHaveBeenCalled()
  })

  it('treats an absent live target as the global lane, like refresh routing', () => {
    mocks.rateLimits.antigravityTarget = undefined
    mocks.hostEntry = {
      reading: reading(99),
      accounts: [{ accountId: 'host-acc' }],
      expiresAt: 4_102_444_800_000
    }
    const { result } = renderHook(() => useProviderSummaryUsage(HOST, false, null))
    expect(result.current.antigravity.limits?.session?.usedPercent).toBe(11)
    expect(mocks.requestHost).not.toHaveBeenCalled()
  })

  it('retries a failed initial host-targeted resolution a bounded number of times', async () => {
    mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    mocks.requestHost.mockRejectedValue(new Error('host read failed'))
    renderHook(() => useProviderSummaryUsage(HOST, false, null))
    expect(mocks.requestHost).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(mocks.requestHost).toHaveBeenCalledTimes(2), { timeout: 2000 })
  })

  // Real retry-cadence delays (250ms/1s/4s) are the subject here and need >9s wall time.
  it('chains host retries on settle so one slow failure cannot spend the budget', async () => {
    mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    const slow = Promise.withResolvers<void>()
    mocks.requestHost.mockReturnValueOnce(slow.promise).mockRejectedValue(new Error('down'))
    renderHook(() => useProviderSummaryUsage(HOST, false, null))
    expect(mocks.requestHost).toHaveBeenCalledTimes(1)
    // ast-grep-ignore: test-no-real-time-wait-tsx -- proving no retry fires during a real 250ms window needs elapsed real time.
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(mocks.requestHost).toHaveBeenCalledTimes(1)
    slow.reject(new Error('slow failure'))
    await vi.waitFor(() => expect(mocks.requestHost).toHaveBeenCalledTimes(2), { timeout: 2000 })
    await vi.waitFor(() => expect(mocks.requestHost).toHaveBeenCalledTimes(4), { timeout: 8000 })
    // ast-grep-ignore: test-no-real-time-wait-tsx -- proving the bounded chain stops needs a real elapsed window after the last retry.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(mocks.requestHost).toHaveBeenCalledTimes(4)
  }, 15000)

  it('retries a pending targeted read after its switch-retry expiry', async () => {
    mocks.wslEntry = {
      usage: { kind: 'pending' },
      accounts: [],
      expiresAt: 1,
      attempts: 1,
      errorStreak: 0
    }
    renderHook(() => useProviderSummaryUsage(WSL, false, null))
    expect(mocks.requestWsl).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(mocks.requestWsl).toHaveBeenCalledTimes(2), { timeout: 2000 })
  })

  it('retries a switched host read after its switch-retry expiry', async () => {
    mocks.rateLimits.antigravityTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    mocks.hostEntry = {
      reading: null,
      accounts: [],
      expiresAt: 1,
      switchAttempts: 1
    }
    const { result } = renderHook(() => useProviderSummaryUsage(HOST, false, null))
    expect(result.current.antigravity.limits).toBeNull()
    expect(mocks.requestHost).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(mocks.requestHost).toHaveBeenCalledTimes(2), {
      timeout: 2000
    })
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

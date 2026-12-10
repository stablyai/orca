// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'

const mocks = vi.hoisted(() => {
  const state: { distro: string | null; readUsageForRuntimeTarget: Mock } = {
    distro: null,
    readUsageForRuntimeTarget: vi.fn()
  }
  return state
})

vi.mock('@/runtime/provider-accounts/ownership/use-active-account-owner', () => ({
  useActiveAccountOwner: () => ({ target: { kind: 'local' }, wslHostDistro: mocks.distro })
}))
vi.mock('@/attention/orca-window-foreground-focus', () => ({
  isOrcaWindowForegroundFocused: () => true
}))
vi.mock('../../../store/index', () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({
      settings: null,
      statusBarVisible: true,
      statusBarItems: undefined,
      runtimeEnvironments: []
    })
}))

const { useOwnerUsageRateLimits } = await import('./use-owner-usage-rate-limits')

function copilot(usedPercent: number): ProviderRateLimits {
  return {
    provider: 'copilot',
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    buckets: [],
    updatedAt: 1,
    error: null,
    status: 'ok'
  }
}

const WSL_TARGET = (distro: string) => ({ runtime: 'wsl', wslDistro: distro })

describe('Copilot usage on a WSL host', () => {
  beforeEach(() => {
    mocks.distro = null
    mocks.readUsageForRuntimeTarget.mockReset().mockReturnValue(new Promise(() => {}))
    Object.assign(window, {
      api: {
        rateLimits: {
          readUsageForRuntimeTarget: mocks.readUsageForRuntimeTarget,
          readAntigravityUsageForTarget: vi.fn().mockReturnValue(new Promise(() => {}))
        }
      }
    })
  })
  afterEach(() => cleanup())

  it("shows the distro's Copilot reading instead of an unavailable placeholder", async () => {
    mocks.distro = 'Ubuntu'
    mocks.readUsageForRuntimeTarget.mockResolvedValue({
      copilot: { accountId: null, reading: copilot(42) }
    })
    const local = createEmptyRateLimitState({ copilot: copilot(20) })
    const { result } = renderHook(() => useOwnerUsageRateLimits(local))
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalledWith(WSL_TARGET('Ubuntu'), [
      'claude',
      'codex'
    ])
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalledWith(WSL_TARGET('Ubuntu'), ['copilot'])
    await act(async () => {})
    expect(result.current.rateLimits.copilot?.session?.usedPercent).toBe(42)
    expect(result.current.rateLimits.copilot?.usageMetadata?.unverifiableOwner).toBeUndefined()
  })

  it("never holds the distro's Claude reading behind a slow Copilot read", async () => {
    mocks.distro = 'Alma'
    const claude: ProviderRateLimits = { ...copilot(66), provider: 'claude' }
    mocks.readUsageForRuntimeTarget.mockImplementation((_target: unknown, providers: string[]) =>
      providers.includes('copilot')
        ? new Promise(() => {})
        : Promise.resolve({ claude: { accountId: null, reading: claude } })
    )
    const local = createEmptyRateLimitState({ copilot: copilot(20) })
    const { result } = renderHook(() => useOwnerUsageRateLimits(local))
    await act(async () => {})
    expect(result.current.rateLimits.claude?.session?.usedPercent).toBe(66)
    expect(result.current.rateLimits.copilot?.status).toBe('fetching')
  })

  it('says Copilot is not set up on the distro rather than showing Windows numbers', async () => {
    mocks.distro = 'Debian'
    const signedOut: ProviderRateLimits = {
      ...copilot(0),
      session: null,
      status: 'unavailable',
      error: 'No GitHub Copilot CLI sign-in found in WSL (Debian)',
      usageMetadata: { source: 'cli', failureKind: 'missing-credentials' }
    }
    mocks.readUsageForRuntimeTarget.mockResolvedValue({
      copilot: { accountId: null, reading: signedOut }
    })
    const local = createEmptyRateLimitState({ copilot: copilot(20) })
    const { result } = renderHook(() => useOwnerUsageRateLimits(local))
    await act(async () => {})
    expect(result.current.rateLimits.copilot?.session).toBeNull()
    expect(result.current.rateLimits.copilot?.usageMetadata?.ownerNotSetUp?.kind).toBe(
      'not-configured'
    )
  })

  it('does not read the distro for Copilot when it is not set up on this desktop', async () => {
    mocks.distro = 'Fedora'
    const { result } = renderHook(() => useOwnerUsageRateLimits(createEmptyRateLimitState()))
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalledWith(WSL_TARGET('Fedora'), [
      'claude',
      'codex'
    ])
    expect(result.current.rateLimits.copilot).toBeNull()
  })

  it("refreshes the distro's Copilot reading on an explicit refresh", async () => {
    mocks.distro = 'Kali'
    mocks.readUsageForRuntimeTarget.mockResolvedValue({
      copilot: { accountId: null, reading: copilot(10) }
    })
    const local = createEmptyRateLimitState({ copilot: copilot(20) })
    const { result } = renderHook(() => useOwnerUsageRateLimits(local))
    await act(async () => {})
    mocks.readUsageForRuntimeTarget.mockResolvedValue({
      copilot: { accountId: null, reading: copilot(55) }
    })
    await act(async () => {
      await result.current.refreshRemote?.(undefined, 'copilot')
    })
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenLastCalledWith(
      WSL_TARGET('Kali'),
      ['copilot'],
      true
    )
    expect(result.current.rateLimits.copilot?.session?.usedPercent).toBe(55)
  })
})

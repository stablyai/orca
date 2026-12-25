// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import {
  buildStatusBarUsageSettings,
  getVisibleUsageProvider
} from '../composition/status-bar-provider-visibility'

const mocks = vi.hoisted(() => {
  const state: {
    distro: string | null
    settings: unknown
    statusBarVisible: boolean
    statusBarItems: string[] | undefined
    focused: boolean
    readUsageForRuntimeTarget: Mock
    readAntigravityUsageForTarget: Mock
  } = {
    distro: null,
    settings: null,
    statusBarVisible: true,
    statusBarItems: undefined,
    focused: true,
    readUsageForRuntimeTarget: vi.fn(),
    readAntigravityUsageForTarget: vi.fn()
  }
  return state
})

vi.mock('@/runtime/provider-accounts/ownership/use-active-account-owner', () => ({
  useActiveAccountOwner: () => ({ target: { kind: 'local' }, wslHostDistro: mocks.distro })
}))
vi.mock('@/attention/orca-window-foreground-focus', () => ({
  isOrcaWindowForegroundFocused: () => mocks.focused
}))
vi.mock('../../../store/index', async () => ({
  useAppStore: (await import('zustand')).create(() => ({
    get settings() {
      return mocks.settings
    },
    get statusBarVisible() {
      return mocks.statusBarVisible
    },
    get statusBarItems() {
      return mocks.statusBarItems
    },
    runtimeEnvironments: []
  }))
}))

const { useAccountOwnerUsage, useOwnerUsageRateLimits } =
  await import('./use-owner-usage-rate-limits')
const { readWslProviderUsage, wslProviderUsageKey } =
  await import('@/runtime/provider-accounts/observations/wsl-owner-usage-store')
const { invalidateWslAntigravityOwnerUsage } =
  await import('@/runtime/provider-accounts/observations/wsl-antigravity-owner-usage-store')

function provider(id: ProviderRateLimits['provider'], usedPercent: number): ProviderRateLimits {
  return {
    provider: id,
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'ok'
  }
}

const local = createEmptyRateLimitState({ claude: provider('claude', 11) })
// A fixed far-future deadline: the window is still active whenever this runs.
const FAR_RETRY_AT_MS = 4_102_444_800_000

describe('WSL host owner usage', () => {
  beforeEach(() => {
    mocks.distro = null
    mocks.settings = null
    mocks.statusBarVisible = true
    mocks.statusBarItems = undefined
    mocks.focused = true
    mocks.readUsageForRuntimeTarget.mockReset().mockReturnValue(new Promise(() => {}))
    mocks.readAntigravityUsageForTarget.mockReset().mockReturnValue(new Promise(() => {}))
    Object.assign(window, {
      api: {
        rateLimits: {
          readUsageForRuntimeTarget: mocks.readUsageForRuntimeTarget,
          readAntigravityUsageForTarget: mocks.readAntigravityUsageForTarget
        }
      }
    })
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it("shows a focused WSL host's distro usage, never the host runtime's numbers", async () => {
    mocks.distro = 'Alpine'
    let resolveRead: (value: unknown) => void = () => {}
    mocks.readUsageForRuntimeTarget.mockReturnValue(
      new Promise((resolve) => (resolveRead = resolve))
    )
    const { result, rerender } = renderHook(() => useOwnerUsageRateLimits(local))
    // Pending: no host-runtime number may stand in for the distro's.
    expect(result.current.rateLimits.claude?.session).toBeNull()
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalledWith(
      { runtime: 'wsl', wslDistro: 'Alpine' },
      ['claude', 'codex']
    )
    const reading = provider('claude', 77)
    await act(async () => resolveRead({ claude: { accountId: null, reading } }))
    expect(result.current.rateLimits.claude?.session?.usedPercent).toBe(77)
    mocks.distro = null
    rerender()
    expect(result.current.rateLimits).toBe(local)
  })

  it("drops a distro reading taken for an account that isn't selected", async () => {
    mocks.distro = 'Arch'
    mocks.settings = {
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { Arch: 'current' } }
    }
    const reading = provider('claude', 66)
    mocks.readUsageForRuntimeTarget.mockResolvedValue({
      claude: { accountId: 'previous', reading }
    })
    const { result } = renderHook(() => useOwnerUsageRateLimits(local))
    await act(async () => {})
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalled()
    expect(result.current.rateLimits.claude?.session).toBeNull()
  })

  it('fails closed when this client cannot read the distro', async () => {
    mocks.distro = 'Fedora'
    mocks.readUsageForRuntimeTarget.mockResolvedValue(null)
    const { result } = renderHook(() => useOwnerUsageRateLimits(local))
    await act(async () => {})
    expect(result.current.rateLimits.claude?.usageMetadata?.unverifiableOwner).toBe(true)
    expect(result.current.rateLimits.claude?.session).toBeNull()
  })

  it('keeps a forced refresh from re-reading inside a Retry-After window', async () => {
    mocks.distro = 'Gentoo'
    const reading = {
      ...provider('claude', 50),
      usageMetadata: { retryAtMs: FAR_RETRY_AT_MS }
    }
    mocks.readUsageForRuntimeTarget.mockResolvedValue({ claude: { accountId: null, reading } })
    const { result } = renderHook(() => useOwnerUsageRateLimits(local))
    await act(async () => {})
    await act(async () => {
      await result.current.refreshRemote?.()
    })
    // Only Codex, which carries no Retry-After, is read again.
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenLastCalledWith(
      { runtime: 'wsl', wslDistro: 'Gentoo' },
      ['codex'],
      true
    )
  })

  it('queues a scoped refresh behind the same account in an automatic batch', async () => {
    mocks.distro = 'Debian'
    const automatic = Promise.withResolvers<unknown>()
    mocks.readUsageForRuntimeTarget.mockReturnValueOnce(automatic.promise).mockResolvedValue({
      claude: { accountId: null, reading: provider('claude', 61) }
    })
    const { result } = renderHook(() => useOwnerUsageRateLimits(local))
    let pending: Promise<void> | undefined
    await act(async () => {
      pending = result.current.refreshRemote?.(['claude'])
    })
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalledTimes(1)

    await act(async () => {
      automatic.resolve({ claude: { accountId: null, reading: provider('claude', 24) } })
      await pending
    })
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenLastCalledWith(
      { runtime: 'wsl', wslDistro: 'Debian' },
      ['claude'],
      true
    )
    expect(result.current.rateLimits.claude?.session?.usedPercent).toBe(61)
  })

  it('re-reads a provider whose reading main could not attribute', async () => {
    vi.useFakeTimers()
    mocks.distro = 'Void'
    mocks.readUsageForRuntimeTarget.mockResolvedValue({})
    const { result } = renderHook(() => useOwnerUsageRateLimits(local))
    await act(async () => {})
    expect(result.current.rateLimits.claude?.session).toBeNull()
    const reading = provider('claude', 44)
    mocks.readUsageForRuntimeTarget.mockResolvedValue({ claude: { accountId: null, reading } })
    await act(() => vi.advanceTimersByTimeAsync(6_000))
    expect(result.current.rateLimits.claude?.session?.usedPercent).toBe(44)
  })

  it('keeps a provider the desktop already fetches for the distro live while the other reads', () => {
    mocks.distro = 'Kali'
    const liveLocal = createEmptyRateLimitState({
      claude: provider('claude', 33),
      claudeTarget: { runtime: 'wsl', wslDistro: 'Kali' }
    })
    const { result } = renderHook(() => useOwnerUsageRateLimits(liveLocal))
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalledWith(
      { runtime: 'wsl', wslDistro: 'Kali' },
      ['codex']
    )
    expect(result.current.rateLimits.claude?.session?.usedPercent).toBe(33)
    expect(result.current.rateLimits.codex?.status).toBe('fetching')
  })

  it('shows and refreshes the GLM plan saved in this Orca, but no other desktop-only reading', async () => {
    mocks.distro = 'Ubuntu'
    mocks.readUsageForRuntimeTarget.mockResolvedValue({})
    const refreshZcode = vi.fn().mockResolvedValue(undefined)
    Object.assign(window.api.rateLimits, { refreshZcode })
    const glm = provider('zcode', 29)
    const desktopLocal = createEmptyRateLimitState({
      zcode: glm,
      minimax: provider('minimax', 12),
      zcodePlanApiKeyConfigured: true
    })
    const { result, rerender } = renderHook(({ state }) => useOwnerUsageRateLimits(state), {
      initialProps: { state: desktopLocal }
    })
    expect(result.current.rateLimits.zcode).toBe(glm)
    expect(result.current.rateLimits.zcodePlanApiKeyConfigured).toBe(true)
    expect(result.current.rateLimits.minimax?.usageMetadata?.unverifiableOwner).toBe(true)
    await act(async () => {
      await result.current.refreshRemote?.()
    })
    expect(refreshZcode).toHaveBeenCalledTimes(1)
    // A ZCode CLI credential read on Windows says nothing about the distro's CLI account.
    rerender({ state: { ...desktopLocal, zcodePlanApiKeyConfigured: false } })
    expect(result.current.rateLimits.zcode?.usageMetadata?.unverifiableOwner).toBe(true)
    expect(result.current.rateLimits.zcode?.session).toBeNull()
    await act(async () => {
      await result.current.refreshRemote?.()
    })
    expect(refreshZcode).toHaveBeenCalledTimes(1)
  })

  it('backs off re-reads of a provider main keeps failing to attribute', async () => {
    vi.useFakeTimers()
    mocks.distro = 'Nix'
    mocks.readUsageForRuntimeTarget.mockResolvedValue({})
    renderHook(() => useOwnerUsageRateLimits(local))
    await act(async () => {})
    const calls = (): number => mocks.readUsageForRuntimeTarget.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(5_100))
    expect(calls()).toBe(2)
    // The second retry waits 10 s, not 5 s.
    await act(() => vi.advanceTimersByTimeAsync(5_100))
    expect(calls()).toBe(2)
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    expect(calls()).toBe(3)
  })

  it('caps a Retry-After at six hours', async () => {
    vi.useFakeTimers()
    mocks.distro = 'Mint'
    const reading = { ...provider('claude', 50), usageMetadata: { retryAtMs: FAR_RETRY_AT_MS } }
    const claude = { accountId: null, reading }
    mocks.readUsageForRuntimeTarget.mockResolvedValue({ claude, codex: claude })
    const { result } = renderHook(() => useOwnerUsageRateLimits(local))
    await act(async () => {})
    await act(() => vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000 - 1_000))
    await act(async () => {
      await result.current.refreshRemote?.()
    })
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(2_000))
    await act(async () => {
      await result.current.refreshRemote?.()
    })
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalledTimes(2)
  })

  it('does not schedule idle re-reads after an attributed reading, and refreshes on focus or desktop poll', async () => {
    vi.useFakeTimers()
    mocks.distro = 'Suse'
    const reading = provider('claude', 50)
    mocks.readUsageForRuntimeTarget.mockResolvedValue({
      claude: { accountId: null, reading },
      codex: { accountId: null, reading: provider('codex', 25) }
    })
    const { rerender } = renderHook(({ state }) => useOwnerUsageRateLimits(state), {
      initialProps: { state: local }
    })
    await act(async () => {})
    await act(() => vi.advanceTimersByTimeAsync(180_000))
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalledTimes(1)

    // Returning focus after the TTL refreshes the distro reading.
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalledTimes(2)

    // Piggybacking on the desktop poller refreshes after the TTL without its own timer.
    await act(() => vi.advanceTimersByTimeAsync(100_000))
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalledTimes(2)
    // A poll push whose desktop stamps did not advance (gated or WSL-only credentials) still counts.
    const polled = { ...local }
    await act(async () => {
      rerender({ state: polled })
    })
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalledTimes(3)
  })

  it('keeps a manual reading across automatic policy skips until its authorization ends', async () => {
    vi.useFakeTimers()
    mocks.distro = 'Oracle'
    mocks.settings = { claudeOAuthUsageEnabled: true }
    const start = Date.now()
    const window5h = (usedPercent: number, resetsAt: number | null) => ({
      usedPercent,
      windowMinutes: 300,
      resetsAt,
      resetDescription: null
    })
    const claude: ProviderRateLimits = {
      ...provider('claude', 42),
      session: window5h(42, start + 150_000),
      weekly: window5h(17, null)
    }
    const skip = { accountId: null, reading: null, automaticUsageOff: true }
    let automatic: Record<string, unknown> = {
      claude: { accountId: null, reading: provider('claude', 5) },
      codex: { accountId: null, reading: provider('codex', 6) }
    }
    const manual = {
      claude: { ...skip, reading: claude, login: 'claude-login' },
      // Main could not read this login, so the first check that can supplies it.
      codex: { ...skip, reading: provider('codex', 24) }
    }
    mocks.readUsageForRuntimeTarget.mockImplementation(
      async (_target: unknown, _providers: unknown, explicit?: boolean) =>
        explicit ? manual : automatic
    )
    const { result, rerender } = renderHook(() => useOwnerUsageRateLimits(local))
    const automaticRead = async (): Promise<void> => {
      await act(() => vi.advanceTimersByTimeAsync(90_001))
      const before = mocks.readUsageForRuntimeTarget.mock.calls.length
      await act(async () => window.dispatchEvent(new Event('focus')))
      expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalledTimes(before + 1)
    }
    await act(async () => {})
    expect(result.current.rateLimits.claude?.session?.usedPercent).toBe(5)

    // Turning a provider off still clears a reading the user never asked for.
    automatic = { claude: skip, codex: skip }
    await automaticRead()
    expect(result.current.rateLimits.claude).toBeNull()
    expect(result.current.rateLimits.codex).toBeNull()

    await act(async () => result.current.refreshRemote?.())
    await automaticRead()
    const heldLogins = () => mocks.readUsageForRuntimeTarget.mock.lastCall?.[3]
    expect(heldLogins()).toEqual({ claude: 'claude-login', codex: null })
    expect(result.current.rateLimits.claude?.weekly?.usedPercent).toBe(17)
    expect(result.current.rateLimits.claude?.updatedAt).toBe(claude.updatedAt)
    expect(result.current.rateLimits.codex?.session?.usedPercent).toBe(24)
    // The session window reset at 150 s, so its old percentage must not outlive it.
    expect(result.current.rateLimits.claude?.session).toBeNull()

    automatic = { claude: skip, codex: { ...skip, login: 'codex-login' } }
    await automaticRead()
    // The kept readings' logins go with the check, so main can say one was replaced.
    automatic = { claude: { ...skip, heldLoginChanged: true }, codex: skip }
    await automaticRead()
    expect(heldLogins()).toEqual({ claude: 'claude-login', codex: 'codex-login' })
    // The row stays without a number, or Refresh all could no longer reach the new login.
    const replaced = { status: 'error', session: null, weekly: null }
    expect(result.current.rateLimits.claude).toMatchObject(replaced)
    expect(result.current.rateLimits.codex?.session?.usedPercent).toBe(24)
    automatic = { claude: skip, codex: skip }
    await automaticRead()
    expect(result.current.rateLimits.claude).toMatchObject(replaced)
    await act(async () => result.current.refreshRemote?.())
    expect(result.current.rateLimits.claude?.weekly?.usedPercent).toBe(17)

    // An unmarked null is main withdrawing the reading.
    automatic = { claude: { accountId: null, reading: null }, codex: skip }
    await automaticRead()
    expect(result.current.rateLimits.claude).toBeNull()
    expect(result.current.rateLimits.codex?.session?.usedPercent).toBe(24)

    automatic = { claude: skip, codex: skip }
    await act(async () => result.current.refreshRemote?.())
    expect(result.current.rateLimits.claude).not.toBeNull()
    mocks.settings = { claudeOAuthUsageEnabled: false }
    rerender()
    expect(result.current.rateLimits.claude).toBeNull()
    expect(readWslProviderUsage(wslProviderUsageKey('Oracle', 'claude', null))).toBeNull()
    mocks.settings = { claudeOAuthUsageEnabled: true }
    rerender()
    await act(async () => {})
    expect(result.current.rateLimits.claude).toBeNull()
  })

  it('evicts cached entries when account or distro owners are removed', async () => {
    mocks.distro = 'Debian'
    const retiredIds = ['acct-1', 'acct-2', 'acct-3']
    const { rerender, unmount } = renderHook(() => useOwnerUsageRateLimits(local))

    for (const id of retiredIds) {
      mocks.settings = {
        activeCodexManagedAccountIdsByRuntime: { host: null, wsl: { Debian: id } }
      }
      mocks.readUsageForRuntimeTarget.mockResolvedValue({
        codex: { accountId: id, reading: provider('codex', 40) }
      })
      rerender()
      await act(async () => {})
      expect(readWslProviderUsage(wslProviderUsageKey('Debian', 'codex', id))).not.toBeNull()
    }

    // All previously retired accounts were evicted on switch.
    expect(readWslProviderUsage(wslProviderUsageKey('Debian', 'codex', 'acct-1'))).toBeNull()
    expect(readWslProviderUsage(wslProviderUsageKey('Debian', 'codex', 'acct-2'))).toBeNull()

    // Removing the distro owner evicts its remaining entries too.
    mocks.distro = null
    rerender()
    expect(readWslProviderUsage(wslProviderUsageKey('Debian', 'codex', 'acct-3'))).toBeNull()
    unmount()
  })

  it('reads WSL Antigravity usage on an isolated lane, keeps holds across switches, and invalidates cleanly', async () => {
    mocks.distro = 'Ubuntu-Agy'
    mocks.readUsageForRuntimeTarget.mockResolvedValue({
      claude: { accountId: null, reading: provider('claude', 20) }
    })
    const agyPending = Promise.withResolvers<unknown>()
    mocks.readAntigravityUsageForTarget.mockReturnValueOnce(agyPending.promise)
    const { result, rerender } = renderHook(() => useOwnerUsageRateLimits(local))
    await act(async () => {})
    // Claude renders immediately while Antigravity is still probing WSL.
    expect(result.current.rateLimits.claude?.session?.usedPercent).toBe(20)
    expect(result.current.rateLimits.antigravity?.status).toBe('fetching')
    expect(result.current.rateLimits.antigravityTarget).toEqual({
      runtime: 'wsl',
      wslDistro: 'Ubuntu-Agy'
    })

    const heldReading: ProviderRateLimits = {
      ...provider('antigravity', 0),
      session: null,
      status: 'unavailable',
      usageMetadata: { failureKind: 'missing-credentials', retryAtMs: Number.MAX_SAFE_INTEGER }
    }
    const agyAccount = {
      accountId: 'agy-1',
      email: 'dev@example.com',
      active: true,
      selected: true,
      rateLimits: provider('antigravity', 15)
    }
    await act(async () => {
      agyPending.resolve({ reading: heldReading, accounts: [agyAccount] })
    })
    expect(result.current.rateLimits.antigravity?.status).toBe('unavailable')
    expect(result.current.rateLimits.antigravityAccounts).toEqual([agyAccount])

    // Leaving and returning to the distro preserves the sign-in hold instead of reopening browser sign-in.
    mocks.distro = null
    rerender()
    mocks.distro = 'Ubuntu-Agy'
    rerender()
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(1)

    // A wildcard invalidation (default-distro fallback) must never clear another distro's sign-in hold.
    await act(async () => {
      invalidateWslAntigravityOwnerUsage(null)
    })
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(1)

    mocks.readAntigravityUsageForTarget.mockResolvedValueOnce({
      reading: provider('antigravity', 14),
      accounts: [agyAccount]
    })
    await act(async () => {
      await result.current.refreshRemote?.()
    })
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(2)
    expect(result.current.rateLimits.antigravity?.session?.usedPercent).toBe(14)

    // Switching WSL Antigravity accounts immediately clears stale quota and active accounts, then re-reads.
    const nextRead = Promise.withResolvers<unknown>()
    mocks.readAntigravityUsageForTarget.mockReturnValueOnce(nextRead.promise)
    act(() => {
      invalidateWslAntigravityOwnerUsage('Ubuntu-Agy')
    })
    expect(result.current.rateLimits.antigravity?.status).toBe('fetching')
    expect(result.current.rateLimits.antigravityAccounts).toEqual([])
    await act(async () => {
      nextRead.resolve({ reading: provider('antigravity', 3), accounts: [] })
    })
    expect(result.current.rateLimits.antigravity?.session?.usedPercent).toBe(3)
  })

  it('reuses live desktop Antigravity usage for named or default WSL distros and hides unconfigured providers', async () => {
    mocks.distro = 'Ubuntu-Live'
    mocks.readUsageForRuntimeTarget.mockResolvedValue({})
    const refreshAntigravity = vi.fn().mockResolvedValue(undefined)
    Object.assign(window.api.rateLimits, { refreshAntigravity })
    const unavailable = (id: ProviderRateLimits['provider']): ProviderRateLimits => ({
      provider: id,
      session: null,
      weekly: null,
      updatedAt: 1,
      error: 'Not installed',
      status: 'unavailable',
      usageMetadata: { failureKind: 'cli-unavailable' }
    })
    const liveAgy = provider('antigravity', 9)
    const liveAgyAccounts = [
      { accountId: 'a1', email: 'a@example.com', active: true, selected: true, rateLimits: liveAgy }
    ]
    const desktopLocal = createEmptyRateLimitState({
      antigravity: liveAgy,
      antigravityTarget: { runtime: 'wsl', wslDistro: 'Ubuntu-Live' },
      antigravityAccounts: liveAgyAccounts,
      opencodeGo: unavailable('opencode-go'),
      kimi: unavailable('kimi'),
      minimax: unavailable('minimax'),
      grok: unavailable('grok'),
      cursor: unavailable('cursor'),
      zcode: unavailable('zcode'),
      muse: unavailable('muse')
    })

    const { result, rerender } = renderHook(({ state }) => useOwnerUsageRateLimits(state), {
      initialProps: { state: desktopLocal }
    })
    expect(mocks.readAntigravityUsageForTarget).not.toHaveBeenCalled()
    expect(result.current.rateLimits.antigravity).toBe(liveAgy)
    expect(result.current.rateLimits.antigravityAccounts).toEqual(liveAgyAccounts)
    // Uninstalled desktop providers stay null instead of turning into "WSL usage isn't shown yet".
    expect(result.current.rateLimits.opencodeGo).toBeNull()
    expect(result.current.rateLimits.kimi).toBeNull()
    expect(result.current.rateLimits.minimax).toBeNull()
    expect(result.current.rateLimits.grok).toBeNull()
    expect(result.current.rateLimits.cursor).toBeNull()
    expect(result.current.rateLimits.zcode).toBeNull()
    expect(result.current.rateLimits.muse).toBeNull()

    // "Default distro" (wslDistro: null) matched via resolved authProvenance also stays live without double-probing.
    const defaultDistroAgy: ProviderRateLimits = {
      ...liveAgy,
      usageMetadata: { authProvenance: 'wsl:ubuntu-live:account:a1' }
    }
    rerender({
      state: createEmptyRateLimitState({
        antigravity: defaultDistroAgy,
        antigravityTarget: { runtime: 'wsl', wslDistro: null },
        antigravityAccounts: liveAgyAccounts
      })
    })
    expect(mocks.readAntigravityUsageForTarget).not.toHaveBeenCalled()
    expect(result.current.rateLimits.antigravity).toBe(defaultDistroAgy)

    await act(async () => {
      await result.current.refreshRemote?.()
    })
    expect(refreshAntigravity).toHaveBeenCalledTimes(1)
  })

  it('skips WSL Antigravity probing when statusBarVisible is false, hidden from statusBarItems, or excluded by caller', () => {
    mocks.distro = 'Ubuntu-Hidden'
    mocks.statusBarVisible = false
    const { result, rerender } = renderHook(() => useOwnerUsageRateLimits(local))
    expect(mocks.readAntigravityUsageForTarget).not.toHaveBeenCalled()
    expect(result.current.rateLimits.antigravity).toBeNull()

    mocks.statusBarVisible = true
    mocks.statusBarItems = ['claude', 'codex']
    rerender()
    expect(mocks.readAntigravityUsageForTarget).not.toHaveBeenCalled()

    mocks.statusBarItems = ['claude', 'codex', 'antigravity']
    const claudeOnly = renderHook(() =>
      useAccountOwnerUsage(
        { target: { kind: 'local' }, wslHostDistro: 'Ubuntu-ClaudeOnly' },
        local,
        null,
        {
          includeAntigravity: false
        }
      )
    )
    expect(mocks.readAntigravityUsageForTarget).not.toHaveBeenCalled()
    expect(claudeOnly.result.current.rateLimits.antigravity).toBeNull()

    rerender()
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(1)
  })

  it('settles unavailable WSL Antigravity readings until explicit refresh or account mutation', async () => {
    vi.useFakeTimers()
    mocks.distro = 'Ubuntu-Absent'
    mocks.readUsageForRuntimeTarget.mockResolvedValue({})
    const missingCli: ProviderRateLimits = {
      ...provider('antigravity', 0),
      session: null,
      status: 'unavailable',
      usageMetadata: { failureKind: 'cli-unavailable' }
    }
    mocks.readAntigravityUsageForTarget.mockResolvedValue({ reading: missingCli, accounts: [] })

    const { result, rerender } = renderHook(({ state }) => useOwnerUsageRateLimits(state), {
      initialProps: { state: local }
    })
    await act(async () => {})
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(1)

    // Repeated focus and desktop-poller pushes over 15 minutes must not re-spawn WSL agy.
    for (let i = 0; i < 6; i += 1) {
      await act(() => vi.advanceTimersByTimeAsync(150_000))
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
        rerender({ state: { ...local } })
      })
    }
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(1)

    // After the 30-minute unavailable cooldown elapses, a temporary outage can recover automatically.
    mocks.readAntigravityUsageForTarget.mockResolvedValueOnce({
      reading: provider('antigravity', 19),
      accounts: []
    })
    await act(() => vi.advanceTimersByTimeAsync(16 * 60 * 1000))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(2)
    expect(result.current.rateLimits.antigravity?.session?.usedPercent).toBe(19)

    // Signed-out (missing-credentials) also uses the long cooldown and is lifted immediately on account mutation.
    const signedOut: ProviderRateLimits = {
      ...provider('antigravity', 0),
      session: null,
      status: 'unavailable',
      usageMetadata: { failureKind: 'missing-credentials' }
    }
    mocks.readAntigravityUsageForTarget.mockResolvedValueOnce({ reading: signedOut, accounts: [] })
    await act(() => vi.advanceTimersByTimeAsync(100_000))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(3)
    await act(() => vi.advanceTimersByTimeAsync(600_000))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(3)

    // Explicit refresh lifts the cooldown immediately as well.
    mocks.readAntigravityUsageForTarget.mockResolvedValueOnce({ reading: signedOut, accounts: [] })
    await act(async () => {
      await result.current.refreshRemote?.()
    })
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(4)

    mocks.readAntigravityUsageForTarget.mockResolvedValueOnce({
      reading: provider('antigravity', 7),
      accounts: []
    })
    await act(async () => {
      invalidateWslAntigravityOwnerUsage('Ubuntu-Absent')
    })
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(5)
    expect(result.current.rateLimits.antigravity?.session?.usedPercent).toBe(7)
  })

  it('backs off transient WSL Antigravity errors exponentially instead of re-polling every 90s', async () => {
    vi.useFakeTimers()
    mocks.distro = 'Ubuntu-Err'
    mocks.readUsageForRuntimeTarget.mockResolvedValue({})
    const failedRead: ProviderRateLimits = {
      ...provider('antigravity', 0),
      session: null,
      status: 'error',
      error: 'Timed out'
    }
    mocks.readAntigravityUsageForTarget.mockResolvedValue({ reading: failedRead, accounts: [] })

    const { result, rerender } = renderHook(({ state }) => useOwnerUsageRateLimits(state), {
      initialProps: { state: local }
    })
    await act(async () => {})
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(1)

    // 90s later is still inside the first 180s error backoff window.
    await act(() => vi.advanceTimersByTimeAsync(100_000))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      rerender({ state: { ...local } })
    })
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(1)

    // After 180s total, the 1st retry runs; its failure doubles backoff to 360s.
    await act(() => vi.advanceTimersByTimeAsync(85_000))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(2)

    await act(() => vi.advanceTimersByTimeAsync(200_000))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(2)

    // After 360s since the 2nd failure (total ~10 min), only 3 probes ran total; a success resets backoff.
    mocks.readAntigravityUsageForTarget.mockResolvedValueOnce({
      reading: provider('antigravity', 12),
      accounts: []
    })
    await act(() => vi.advanceTimersByTimeAsync(165_000))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(mocks.readAntigravityUsageForTarget).toHaveBeenCalledTimes(3)
    expect(result.current.rateLimits.antigravity?.session?.usedPercent).toBe(12)
  })

  it('isolates WSL Copilot lane from Claude/Codex, preserves setup visibility, gates policy, and bounds retries', async () => {
    vi.useFakeTimers()
    const copilotLocal = createEmptyRateLimitState({
      copilot: provider('copilot', 20),
      copilotAuthConfigured: true
    })
    const unavailable = (
      failureKind: 'missing-credentials' | 'usage-unavailable' | 'unknown',
      account?: { id: string; email: null }
    ): ProviderRateLimits => ({
      ...provider('copilot', 0),
      session: null,
      status: 'unavailable',
      usageMetadata: { source: 'cli', failureKind, ...(account ? { account } : {}) }
    })

    // Unconfigured locally: never probes WSL for Copilot.
    mocks.distro = 'Fedora-NoCopilot'
    const unconfigured = renderHook(() => useOwnerUsageRateLimits(createEmptyRateLimitState()))
    expect(mocks.readUsageForRuntimeTarget).toHaveBeenCalledWith(
      { runtime: 'wsl', wslDistro: 'Fedora-NoCopilot' },
      ['claude', 'codex']
    )
    expect(unconfigured.result.current.rateLimits.copilot).toBeNull()
    unconfigured.unmount()

    // Slow Copilot never blocks Claude publish or queued forced reread; confirmed sign-in keeps status bar visible.
    mocks.distro = 'Void-CopilotQueue'
    const claudeAuto = Promise.withResolvers<unknown>()
    const copilotAuto = Promise.withResolvers<unknown>()
    const claudeForced = Promise.withResolvers<unknown>()
    let forcedClaudeStarted = false
    mocks.readUsageForRuntimeTarget
      .mockReset()
      .mockImplementation((_t: unknown, providers: string[], explicit?: boolean) =>
        providers.includes('copilot')
          ? copilotAuto.promise
          : explicit
            ? ((forcedClaudeStarted = true), claudeForced.promise)
            : claudeAuto.promise
      )
    const queued = renderHook(() => useOwnerUsageRateLimits(copilotLocal))
    let refreshAll: Promise<void> | undefined
    await act(async () => {
      refreshAll = queued.result.current.refreshRemote?.()
    })
    await act(async () =>
      claudeAuto.resolve({ claude: { accountId: null, reading: provider('claude', 66) } })
    )
    expect(queued.result.current.rateLimits.claude?.session?.usedPercent).toBe(66)
    expect(forcedClaudeStarted).toBe(true)
    await act(async () => {
      claudeForced.resolve({ claude: { accountId: null, reading: provider('claude', 88) } })
      copilotAuto.resolve({
        copilot: {
          accountId: null,
          reading: unavailable('usage-unavailable', { id: 'wsl-dev', email: null })
        }
      })
      await refreshAll
    })
    expect(queued.result.current.rateLimits.copilotAuthConfigured).toBe(true)
    const usageSettings = buildStatusBarUsageSettings({
      rateLimits: queued.result.current.rateLimits,
      settings: null,
      remoteOwned: true,
      isWslOwner: true,
      detectedAgentIds: null
    })
    expect(
      getVisibleUsageProvider('copilot', queued.result.current.rateLimits.copilot, usageSettings)
    ).not.toBeNull()
    queued.unmount()

    // Policy gating, 30m stable-unavailable cooldown, 90s null TTL, and transient gh ok-preservation + 3m backoff.
    mocks.distro = 'Arch-CopilotPolicy'
    mocks.settings = { disabledTuiAgents: [] }
    mocks.statusBarItems = ['claude', 'codex']
    mocks.readUsageForRuntimeTarget
      .mockReset()
      .mockImplementation((_t: unknown, providers: string[]) =>
        Promise.resolve(
          providers.includes('copilot')
            ? { copilot: { accountId: null, reading: unavailable('missing-credentials') } }
            : {}
        )
      )
    const copilotCalls = () =>
      mocks.readUsageForRuntimeTarget.mock.calls.filter(
        ([, p]) => Array.isArray(p) && p.includes('copilot')
      ).length
    const toggled = renderHook(({ state }) => useOwnerUsageRateLimits(state), {
      initialProps: { state: copilotLocal }
    })
    await act(async () => {})
    expect(copilotCalls()).toBe(0)

    mocks.statusBarItems = ['claude', 'codex', 'copilot']
    toggled.rerender({ state: copilotLocal })
    await act(async () => {})
    expect(copilotCalls()).toBe(1)
    expect(toggled.result.current.rateLimits.copilotAuthConfigured).toBe(false)
    expect(toggled.result.current.rateLimits.copilot?.usageMetadata?.ownerNotSetUp?.kind).toBe(
      'not-configured'
    )
    for (let i = 0; i < 6; i += 1) {
      await act(() => vi.advanceTimersByTimeAsync(120_000))
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
        toggled.rerender({ state: { ...copilotLocal } })
      })
    }
    expect(copilotCalls()).toBe(1)

    mocks.readUsageForRuntimeTarget.mockResolvedValue({
      copilot: { accountId: null, reading: null }
    })
    await act(async () => toggled.result.current.refreshRemote?.(undefined, 'copilot'))
    mocks.readUsageForRuntimeTarget.mockResolvedValue({
      copilot: { accountId: null, reading: provider('copilot', 55) }
    })
    await act(() => vi.advanceTimersByTimeAsync(95_000))
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(toggled.result.current.rateLimits.copilot?.session?.usedPercent).toBe(55)

    mocks.readUsageForRuntimeTarget.mockResolvedValue({
      copilot: { accountId: null, reading: unavailable('unknown') }
    })
    await act(() => vi.advanceTimersByTimeAsync(95_000))
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(toggled.result.current.rateLimits.copilot?.session?.usedPercent).toBe(55)
    await act(() => vi.advanceTimersByTimeAsync(185_000))
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(copilotCalls()).toBe(5)
  })
})

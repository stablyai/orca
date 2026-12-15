// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'

type Handlers = {
  onSnapshot: (snapshot: ProviderAccountsSnapshot) => void
  onError: (error: unknown) => void
  onClosedAfterSnapshot?: () => void
}

type Watcher = { target: RuntimeClientTarget; handlers: Handlers; closed: boolean }

const localOwner = { target: { kind: 'local' as const }, wslHostDistro: null }

const mocks = vi.hoisted(() => {
  const state: {
    owner: RuntimeClientTarget | null
    distro: string | null
    watchers: Watcher[]
    callRuntimeRpc: Mock
    readUsageForRuntimeTarget: Mock
    settings: unknown
  } = {
    owner: { kind: 'local' },
    distro: null,
    watchers: [],
    callRuntimeRpc: vi.fn(),
    readUsageForRuntimeTarget: vi.fn(),
    settings: null
  }
  return state
})

vi.mock('@/runtime/provider-accounts/ownership/use-active-account-owner', () => ({
  useActiveAccountOwner: () =>
    mocks.owner ? { target: mocks.owner, wslHostDistro: mocks.distro } : null
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: mocks.callRuntimeRpc
}))
vi.mock('@/runtime/provider-accounts/observations/runtime-provider-accounts-client', () => ({
  watchProviderAccounts: (target: RuntimeClientTarget, handlers: Handlers) => {
    const watcher = { target, handlers, closed: false }
    mocks.watchers.push(watcher)
    return {
      close: () => {
        watcher.closed = true
      }
    }
  }
}))
vi.mock('@/attention/orca-window-foreground-focus', () => ({
  isOrcaWindowForegroundFocused: () => true
}))
vi.mock('../../../store/index', async () => ({
  useAppStore: (await import('zustand')).create(() => ({
    get settings() {
      return mocks.settings
    },
    runtimeEnvironments: [{ id: 'mini', name: 'Mac Mini' }]
  }))
}))

const { useAccountOwnerUsage, useOwnerUsageRateLimits } =
  await import('./use-owner-usage-rate-limits')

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

function snapshot(rateLimits: ProviderAccountsSnapshot['rateLimits']): ProviderAccountsSnapshot {
  const empty = {
    accounts: [],
    activeAccountId: null,
    activeAccountIdsByRuntime: { host: null, wsl: {} }
  }
  return { claude: empty, codex: empty, rateLimits }
}

const local = createEmptyRateLimitState({ claude: provider('claude', 11) })

describe('useOwnerUsageRateLimits', () => {
  beforeEach(() => {
    mocks.owner = { kind: 'local' }
    mocks.distro = null
    mocks.watchers.length = 0
    mocks.callRuntimeRpc.mockReset()
    mocks.readUsageForRuntimeTarget.mockReset().mockReturnValue(new Promise(() => {}))
    mocks.settings = null
    Object.assign(window, {
      api: { rateLimits: { readUsageForRuntimeTarget: mocks.readUsageForRuntimeTarget } }
    })
  })
  afterEach(() => cleanup())

  it('never shows server A numbers under server B', () => {
    mocks.owner = { kind: 'environment', environmentId: 'mini-a' }
    const { result, rerender } = renderHook(() => useOwnerUsageRateLimits(local))
    const first = mocks.watchers[0]
    act(() =>
      first.handlers.onSnapshot(
        snapshot(createEmptyRateLimitState({ claude: provider('claude', 90) }))
      )
    )
    mocks.owner = { kind: 'environment', environmentId: 'devbox-a' }
    rerender()
    expect(first.closed).toBe(true)
    expect(result.current.rateLimits.claude?.session).toBeNull()
    act(() =>
      first.handlers.onSnapshot(
        snapshot(createEmptyRateLimitState({ claude: provider('claude', 91) }))
      )
    )
    expect(result.current.rateLimits.claude?.session).toBeNull()
  })

  it('retains a host own last snapshot across an intervening owner and replaces or clears on live events', () => {
    mocks.owner = { kind: 'environment', environmentId: 'mini-b' }
    const { result, rerender } = renderHook(() => useOwnerUsageRateLimits(local))
    act(() =>
      mocks.watchers[0].handlers.onSnapshot(
        snapshot(createEmptyRateLimitState({ claude: provider('claude', 90) }))
      )
    )
    mocks.owner = { kind: 'environment', environmentId: 'devbox-b' }
    rerender()
    expect(result.current.rateLimits.claude?.session).toBeNull()
    mocks.owner = { kind: 'environment', environmentId: 'mini-b' }
    rerender()
    expect(result.current.rateLimits.claude?.session?.usedPercent).toBe(90)
    act(() =>
      mocks.watchers[2].handlers.onSnapshot(
        snapshot(createEmptyRateLimitState({ claude: provider('claude', 20) }))
      )
    )
    expect(result.current.rateLimits.claude?.session?.usedPercent).toBe(20)
    act(() => mocks.watchers[2].handlers.onError(new Error('offline')))
    expect(result.current.rateLimits.claude?.session).toBeNull()
  })

  it('stops retrying when a WSL runtime reports desktop-managed accounts', () => {
    vi.useFakeTimers()
    try {
      mocks.owner = { kind: 'environment', environmentId: 'wsl-managed' }
      const { result } = renderHook(() => useOwnerUsageRateLimits(local))
      const managedError = Object.assign(new Error('Managed by desktop'), {
        code: 'accounts_managed_by_desktop'
      })
      act(() => mocks.watchers[0].handlers.onError(managedError))
      expect(mocks.watchers[0].closed).toBe(true)
      expect(result.current.remoteUnreachable).toBe(false)
      expect(result.current.rateLimits.claude?.error).toContain('managed by its host desktop')
      act(() => vi.advanceTimersByTime(60_000))
      expect(mocks.watchers).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores a refresh from an earlier activation after returning to the same owner', async () => {
    mocks.owner = { kind: 'environment', environmentId: 'mini-c' }
    let resolveRefresh: (value: ProviderAccountsSnapshot) => void = () => {}
    mocks.callRuntimeRpc.mockReturnValue(
      new Promise<ProviderAccountsSnapshot>((resolve) => {
        resolveRefresh = resolve
      })
    )
    const { result, rerender } = renderHook(() => useOwnerUsageRateLimits(local))
    const pending = result.current.refreshRemote?.()
    mocks.owner = { kind: 'environment', environmentId: 'devbox-c' }
    rerender()
    mocks.owner = { kind: 'environment', environmentId: 'mini-c' }
    rerender()
    act(() =>
      mocks.watchers[2].handlers.onSnapshot(
        snapshot(createEmptyRateLimitState({ claude: provider('claude', 20) }))
      )
    )
    await act(async () => {
      resolveRefresh(snapshot(createEmptyRateLimitState({ claude: provider('claude', 99) })))
      await pending
    })
    expect(result.current.rateLimits.claude?.session?.usedPercent).toBe(20)
  })
  it('withholds local usage and refresh when a visible owner has no account transport', async () => {
    mocks.owner = null
    const { result } = renderHook(() => useOwnerUsageRateLimits(local))
    expect(result.current.rateLimits.claude?.session).toBeNull()
    expect(result.current.remoteOwner?.environmentId).toBeNull()
    await result.current.refreshRemote?.()
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
    expect(mocks.watchers).toEqual([])
  })

  it('never leaks a paired snapshot into a WSL chat and restores it on return', () => {
    mocks.owner = { kind: 'environment', environmentId: 'mini-d' }
    const { result, rerender } = renderHook(() => useOwnerUsageRateLimits(local))
    const paired = mocks.watchers[0]
    act(() =>
      paired.handlers.onSnapshot(
        snapshot(createEmptyRateLimitState({ claude: provider('claude', 90) }))
      )
    )
    mocks.owner = { kind: 'local' }
    mocks.distro = 'Ubuntu'
    rerender()
    expect(paired.closed).toBe(true)
    expect(result.current.rateLimits.claude?.session).toBeNull()
    act(() =>
      paired.handlers.onSnapshot(
        snapshot(createEmptyRateLimitState({ claude: provider('claude', 99) }))
      )
    )
    expect(result.current.rateLimits.claude?.session).toBeNull()
    mocks.distro = null
    mocks.owner = { kind: 'environment', environmentId: 'mini-d' }
    rerender()
    expect(result.current.rateLimits.claude?.session?.usedPercent).toBe(90)
    act(() =>
      mocks.watchers[1].handlers.onSnapshot(
        snapshot(createEmptyRateLimitState({ claude: provider('claude', 20) }))
      )
    )
    expect(result.current.rateLimits.claude?.session?.usedPercent).toBe(20)
  })

  it('reads the Settings host instead of the focused workspace host', () => {
    mocks.owner = { kind: 'environment', environmentId: 'focused-other-host' }
    const selected: RuntimeClientTarget = { kind: 'environment', environmentId: 'mini' }
    const owner = { target: selected, wslHostDistro: null }
    const { result } = renderHook(() =>
      useAccountOwnerUsage(owner, local, null, { includeAccounts: true })
    )
    expect(result.current.owner).toEqual(owner)
    expect(mocks.watchers[0].target).toEqual(selected)
    const accounts = snapshot(createEmptyRateLimitState({ codex: provider('codex', 37) }))
    act(() => mocks.watchers[0].handlers.onSnapshot(accounts))
    expect(result.current.accounts).toBe(accounts)
    expect(result.current.rateLimits.codex?.session?.usedPercent).toBe(37)
  })

  it('reads local accounts and quotas from one snapshot and flags them after a stream failure', () => {
    const { result, rerender } = renderHook(
      ({ limits }) => useAccountOwnerUsage(localOwner, limits, null, { includeAccounts: true }),
      { initialProps: { limits: local } }
    )
    expect(mocks.watchers[0].target).toEqual({ kind: 'local' })
    const accounts = snapshot(createEmptyRateLimitState({ codex: provider('codex', 37) }))
    act(() => mocks.watchers[0].handlers.onSnapshot(accounts))
    rerender({ limits: createEmptyRateLimitState({ codex: provider('codex', 77) }) })
    expect(result.current.accounts).toBe(accounts)
    expect(result.current.rateLimits.codex?.session?.usedPercent).toBe(37)
    expect(result.current.accountsUnverifiable).toBe(false)
    act(() => mocks.watchers[0].handlers.onError(new Error('account list unavailable')))
    expect(result.current.accounts).toBe(accounts)
    expect(result.current.accountsUnverifiable).toBe(true)
    act(() => mocks.watchers[0].handlers.onSnapshot(snapshot(local)))
    expect(result.current.accountsUnverifiable).toBe(false)
  })

  it('keeps a newer streamed snapshot when an older forced refresh completes', async () => {
    mocks.owner = { kind: 'environment', environmentId: 'mini' }
    let finish: (value: ProviderAccountsSnapshot) => void = () => {}
    mocks.callRuntimeRpc.mockReturnValue(
      new Promise<ProviderAccountsSnapshot>((resolve) => {
        finish = resolve
      })
    )
    const { result } = renderHook(() => useOwnerUsageRateLimits(local))
    const pending = result.current.refreshRemote?.()
    const fresh = snapshot(createEmptyRateLimitState({ codex: provider('codex', 24) }))
    act(() => mocks.watchers[0].handlers.onSnapshot(fresh))
    await act(async () => {
      finish(snapshot(createEmptyRateLimitState({ codex: provider('codex', 90) })))
      await pending
    })
    expect(result.current.accounts).toBe(fresh)
    expect(result.current.rateLimits.codex?.session?.usedPercent).toBe(24)
  })
})

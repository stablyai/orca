// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { AppState } from '../../../store/types'
import type * as RefreshCompletion from './finish-mounted-refresh'
import type { ClaudeRateLimitAccountsState } from '../../../../../shared/agent-accounts/managed-account-types'

type TestState = Pick<
  AppState,
  | 'runtimeEnvironments'
  | 'runtimeStatusByEnvironmentId'
  | 'settings'
  | 'statusBarItems'
  | 'detectedAgentIds'
  | 'rateLimits'
  | 'refreshRateLimits'
>

const mocks = vi.hoisted<{ state: TestState | null; completions: number }>(() => ({
  state: null,
  completions: 0
}))
function state(): TestState {
  if (!mocks.state) {
    throw new Error('Test state not initialized')
  }
  return mocks.state
}
vi.mock('../../../store', () => ({
  useAppStore: (select: (state: TestState) => unknown) => select(state())
}))
vi.mock('./finish-mounted-refresh', async (importOriginal) => {
  const actual = await importOriginal<typeof RefreshCompletion>()
  return {
    ...actual,
    finishMountedRefresh: (mounted: { current: boolean }, complete: () => void) =>
      actual.finishMountedRefresh(mounted, () => {
        mocks.completions += 1
        complete()
      })
  }
})
vi.mock('./use-wsl-owner-usage', () => ({ useWslOwnerUsage: () => ({ state: null }) }))
vi.mock('@/i18n/use-ui-language-revision', () => ({ useUiLanguageRevision: () => 0 }))
vi.mock('./UsagePopoverHeader', () => ({
  UsagePopoverHeader: ({ onRefresh }: { onRefresh: () => void }) => (
    <button onClick={onRefresh}>Refresh all</button>
  )
}))
vi.mock('./UsagePopoverFooter', () => ({ UsagePopoverFooter: () => null }))
vi.mock('./ProviderDetailsMenu', () => ({
  ProviderDetailsMenu: ({ triggerContent }: { triggerContent: React.ReactNode }) => (
    <div>{triggerContent}</div>
  )
}))
vi.mock('./UsageRosterPanel', () => ({
  UsageRow: ({ caption }: { caption: string }) => <span>{caption}</span>
}))

const { AllHostsUsagePanel } = await import('./AllHostsUsagePanel')
const empty = () => ({
  accounts: [],
  activeAccountId: null,
  activeAccountIdsByRuntime: { host: null, wsl: {} }
})
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
const props = {
  onHostViewChange: vi.fn(),
  display: 'used' as const,
  statusBarUsageMode: 'verbose' as const,
  onStatusBarUsageModeChange: vi.fn(),
  renderRow: (_p: unknown, row: React.ReactNode) => row,
  actionsAvailable: true,
  onUsageDetails: vi.fn(),
  onManageAccounts: vi.fn()
}

const FIXED_NOW = 1_800_000_000_000
beforeEach(() => {
  mocks.completions = 0
  vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW)
  mocks.state = {
    runtimeEnvironments: [],
    runtimeStatusByEnvironmentId: new Map(),
    settings: getDefaultSettings('/home/example'),
    statusBarItems: ['claude'],
    detectedAgentIds: ['claude'],
    rateLimits: createEmptyRateLimitState({
      claude: {
        provider: 'claude',
        session: { usedPercent: 20, windowMinutes: 300, resetsAt: null, resetDescription: null },
        weekly: null,
        updatedAt: FIXED_NOW,
        status: 'ok',
        error: null,
        usageMetadata: { readingAccount: { accountId: 'a', runtime: 'host', wslDistro: null } }
      }
    }),
    refreshRateLimits: vi.fn().mockResolvedValue(undefined)
  }
  Object.assign(window, {
    api: {
      claudeAccounts: { list: vi.fn().mockResolvedValue(empty()) },
      codexAccounts: { list: vi.fn().mockResolvedValue(empty()) },
      runtimeEnvironments: { subscribe: vi.fn() }
    }
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('rereads roster on account changes and refresh, discarding older replies and unmounting safely', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const old = deferred<ClaudeRateLimitAccountsState>()
  const fresh = deferred<ClaudeRateLimitAccountsState>()
  const pendingRefresh = deferred<void>()
  const list = vi
    .fn()
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(fresh.promise)
    .mockResolvedValue(empty())
  window.api.claudeAccounts.list = list
  state().refreshRateLimits = vi.fn().mockReturnValue(pendingRefresh.promise)
  const { rerender, unmount } = render(<AllHostsUsagePanel {...props} />)
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1))
  state().settings = { ...state().settings!, activeClaudeManagedAccountId: 'a' }
  rerender(<AllHostsUsagePanel {...props} />)
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
  const roster = (name: string) => ({
    ...empty(),
    accounts: [
      {
        id: 'a',
        email: 'a@example.com',
        displayName: name,
        authMethod: 'subscription-oauth' as const,
        createdAt: 0,
        updatedAt: 0,
        lastAuthenticatedAt: 0
      }
    ],
    activeAccountId: 'a'
  })
  await act(async () => {
    fresh.resolve(roster('New name'))
    await fresh.promise
  })
  expect(screen.getByText(/New name/).textContent).toContain('Updated')
  expect(screen.getByText(/New name/).textContent).not.toMatch(/ago/)
  await act(async () => {
    old.resolve(roster('Old name'))
    await old.promise
  })
  expect(screen.queryByText(/Old name/)).toBeNull()
  fireEvent.click(screen.getByText('Refresh all'))
  await waitFor(() => expect(list).toHaveBeenCalledTimes(3))
  unmount()
  await act(async () => {
    pendingRefresh.resolve()
    await pendingRefresh.promise
  })
  expect(errors).not.toHaveBeenCalled()
  expect(mocks.completions).toBe(0)
})

it('closes a host subscription on removal and opens a fresh one on reconnect', async () => {
  const handlers: Parameters<typeof window.api.runtimeEnvironments.subscribe>[1][] = []
  const closes: ReturnType<typeof vi.fn>[] = []
  window.api.runtimeEnvironments.subscribe = vi.fn<typeof window.api.runtimeEnvironments.subscribe>(
    async (_request, callbacks) => {
      handlers.push(callbacks)
      const unsubscribe = vi.fn()
      closes.push(unsubscribe)
      return { unsubscribe, sendBinary: () => true }
    }
  )
  const host = {
    id: 'remote',
    name: 'Test host',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: 'remote',
    preferredEndpointId: 'remote',
    endpoints: []
  }
  state().runtimeEnvironments = [host]
  const { rerender, unmount } = render(<AllHostsUsagePanel {...props} />)
  await waitFor(() => expect(handlers).toHaveLength(1))
  state().runtimeEnvironments = []
  rerender(<AllHostsUsagePanel {...props} />)
  await waitFor(() => expect(closes[0]).toHaveBeenCalledTimes(1))
  state().runtimeEnvironments = [host]
  rerender(<AllHostsUsagePanel {...props} />)
  await waitFor(() => expect(handlers).toHaveLength(2))
  unmount()
  await waitFor(() => expect(closes[1]).toHaveBeenCalledTimes(1))
})

it('names the reset window as awaiting refresh while keeping a current window', async () => {
  const current = state().rateLimits.claude!
  state().rateLimits = createEmptyRateLimitState({
    claude: {
      ...current,
      session: { ...current.session!, resetsAt: FIXED_NOW - 1 },
      weekly: { ...current.session!, windowMinutes: 10080, resetsAt: FIXED_NOW + 60_000 }
    }
  })
  render(<AllHostsUsagePanel {...props} />)
  expect(await screen.findByText(/5h awaiting refresh/)).toBeTruthy()
})

it('names every reset window even when a reading has both regular and named windows', async () => {
  const current = state().rateLimits.claude!
  state().rateLimits = createEmptyRateLimitState({
    claude: {
      ...current,
      session: { ...current.session!, resetsAt: FIXED_NOW - 1 },
      buckets: [{ ...current.session!, name: 'Model pool', resetsAt: FIXED_NOW - 1 }]
    }
  })
  render(<AllHostsUsagePanel {...props} />)
  expect(await screen.findByText(/5h, Model pool awaiting refresh/)).toBeTruthy()
})

it('does not mark a newly selected account as unselected while its roster reread is pending', async () => {
  const pending = deferred<ClaudeRateLimitAccountsState>()
  const a = {
    id: 'a',
    email: 'a@example.com',
    displayName: 'A',
    authMethod: 'subscription-oauth' as const,
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
  const b = { ...a, id: 'b', email: 'b@example.com', displayName: 'B' }
  const oldRoster = {
    ...empty(),
    accounts: [a, b],
    activeAccountId: 'a',
    activeAccountIdsByRuntime: { host: 'a', wsl: {} }
  }
  window.api.claudeAccounts.list = vi
    .fn()
    .mockResolvedValueOnce(oldRoster)
    .mockReturnValueOnce(pending.promise)
  const view = render(<AllHostsUsagePanel {...props} />)
  await screen.findByText(/A · Updated/)
  state().settings = { ...state().settings!, activeClaudeManagedAccountId: 'b' }
  const prev = state().rateLimits.claude!
  state().rateLimits = createEmptyRateLimitState({
    claude: {
      ...prev,
      usageMetadata: { readingAccount: { accountId: 'b', runtime: 'host', wslDistro: null } }
    }
  })
  view.rerender(<AllHostsUsagePanel {...props} />)
  await waitFor(() => expect(window.api.claudeAccounts.list).toHaveBeenCalledTimes(2))
  expect(screen.queryByText(/B · not selected/)).toBeNull()
  expect(screen.getByText(/Selection updating/)).toBeTruthy()
})

it('commits a refresh completion while the panel is still mounted', async () => {
  const pending = deferred<void>()
  state().refreshRateLimits = vi.fn().mockReturnValue(pending.promise)
  render(<AllHostsUsagePanel {...props} />)
  fireEvent.click(screen.getByText('Refresh all'))
  await act(async () => {
    pending.resolve()
    await pending.promise
  })
  await waitFor(() => expect(mocks.completions).toBe(1))
})

it('marks selection unavailable after a partial provider roster failure', async () => {
  window.api.claudeAccounts.list = vi.fn().mockRejectedValue(new Error('unavailable'))
  render(<AllHostsUsagePanel {...props} />)
  expect(await screen.findByText(/Selection unavailable/)).toBeTruthy()
  expect(screen.queryByText(/not selected/)).toBeNull()
})

it('recovers the current local roster after its All hosts deadline', async () => {
  vi.useFakeTimers()
  const late = deferred<ClaudeRateLimitAccountsState>()
  window.api.claudeAccounts.list = vi.fn().mockReturnValue(late.promise)
  const view = render(<AllHostsUsagePanel {...props} />)
  expect(screen.getByText(/Selection updating/)).toBeTruthy()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000)
  })
  expect(screen.getByText(/Selection unavailable/)).toBeTruthy()
  await act(async () => {
    late.resolve({
      ...empty(),
      accounts: [
        {
          id: 'a',
          email: 'a@example.com',
          displayName: 'Recovered',
          authMethod: 'subscription-oauth',
          createdAt: 0,
          updatedAt: 0,
          lastAuthenticatedAt: 0
        }
      ],
      activeAccountId: 'a'
    })
    await late.promise
  })
  expect(screen.getByText(/Recovered/)).toBeTruthy()
  view.unmount()
  vi.useRealTimers()
})

it('ignores an older roster after the replacement generation reaches its deadline', async () => {
  vi.useFakeTimers()
  const old = deferred<ClaudeRateLimitAccountsState>()
  const current = deferred<ClaudeRateLimitAccountsState>()
  window.api.claudeAccounts.list = vi
    .fn()
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(current.promise)
  const view = render(<AllHostsUsagePanel {...props} />)
  state().settings = { ...state().settings!, activeClaudeManagedAccountId: 'a' }
  view.rerender(<AllHostsUsagePanel {...props} />)
  expect(window.api.claudeAccounts.list).toHaveBeenCalledTimes(2)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000)
  })
  expect(screen.getByText(/Selection unavailable/)).toBeTruthy()
  const roster = (name: string) => ({
    ...empty(),
    accounts: [
      {
        id: 'a',
        email: 'a@example.com',
        displayName: name,
        authMethod: 'subscription-oauth' as const,
        createdAt: 0,
        updatedAt: 0,
        lastAuthenticatedAt: 0
      }
    ],
    activeAccountId: 'a'
  })
  await act(async () => {
    old.resolve(roster('Old generation'))
    await old.promise
  })
  expect(screen.queryByText(/Old generation/)).toBeNull()
  expect(screen.getByText(/Selection unavailable/)).toBeTruthy()
  await act(async () => {
    current.resolve(roster('Current generation'))
    await current.promise
  })
  expect(screen.getByText(/Current generation/)).toBeTruthy()
  view.unmount()
})

it('does not revive a previous roster when settings return to its key', async () => {
  const a = {
    id: 'a',
    email: 'a@example.com',
    displayName: 'Old name',
    authMethod: 'subscription-oauth' as const,
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
  const b = { ...a, id: 'b', email: 'b@example.com', displayName: 'B' }
  const oldRoster = {
    ...empty(),
    accounts: [a, b],
    activeAccountId: 'a',
    activeAccountIdsByRuntime: { host: 'a', wsl: {} }
  }
  const previousRead = deferred<ClaudeRateLimitAccountsState>()
  const currentRead = deferred<ClaudeRateLimitAccountsState>()
  window.api.claudeAccounts.list = vi
    .fn()
    .mockResolvedValueOnce(oldRoster)
    .mockReturnValueOnce(previousRead.promise)
    .mockReturnValueOnce(currentRead.promise)
  state().settings = { ...state().settings!, activeClaudeManagedAccountId: 'a' }
  const view = render(<AllHostsUsagePanel {...props} />)
  await screen.findByText(/Old name/)
  state().settings = { ...state().settings!, activeClaudeManagedAccountId: 'b' }
  view.rerender(<AllHostsUsagePanel {...props} />)
  expect(screen.getByText(/Selection updating/)).toBeTruthy()
  state().settings = { ...state().settings!, activeClaudeManagedAccountId: 'a' }
  const previous = state().rateLimits.claude!
  state().rateLimits = createEmptyRateLimitState({
    claude: {
      ...previous,
      usageMetadata: { readingAccount: { accountId: 'b', runtime: 'host', wslDistro: null } }
    }
  })
  view.rerender(<AllHostsUsagePanel {...props} />)
  expect(window.api.claudeAccounts.list).toHaveBeenCalledTimes(3)
  expect(screen.queryByText(/B · not selected/)).toBeNull()
  expect(screen.queryByText(/Old name/)).toBeNull()
  expect(screen.getByText(/Selection updating/)).toBeTruthy()
  await act(async () => {
    previousRead.resolve(oldRoster)
    await previousRead.promise
  })
  expect(screen.queryByText(/Old name/)).toBeNull()
  expect(screen.getByText(/Selection updating/)).toBeTruthy()
  await act(async () => {
    currentRead.resolve({
      ...oldRoster,
      activeAccountId: 'b',
      activeAccountIdsByRuntime: { host: 'b', wsl: {} }
    })
    await currentRead.promise
  })
  expect(screen.getByText(/B · Updated/)).toBeTruthy()
  expect(screen.queryByText(/B · not selected/)).toBeNull()
})

// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { AppState } from '../../../store/types'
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

const mocks = vi.hoisted<{ state: TestState | null }>(() => ({ state: null }))
function state(): TestState {
  if (!mocks.state) {
    throw new Error('Test state not initialized')
  }
  return mocks.state
}
vi.mock('../../../store', () => ({
  useAppStore: (select: (state: TestState) => unknown) => select(state())
}))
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

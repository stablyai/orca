// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { toast, Toaster } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import {
  CODEX_LOGIN_CANCELLED_MESSAGE,
  CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE
} from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import { getClaudeCliLoginState } from '#shared/agent-accounts/claude/claude-system-default-auth-warning'
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE } from '../../../../../shared/agent-accounts/claude/claude-sign-in-link'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import {
  createClaudeAccountActionRunner,
  createCodexAccountActionRunner,
  createRetryTarget
} from './accounts-pane-account-actions'
import { useRequestedRead } from './claude/accounts-pane-claude-section'
import { cliLoginHint } from './cli-login-hint'
import { readingShowsLogin } from './account-provider'
import {
  buildCodexStatusSwitchGroups,
  getCodexStatusSelection,
  resolveCodexStatusAccountState
} from '../../status-bar/accounts/status-bar-codex-accounts'
import { findLiveUsage } from '../../status-bar/accounts/status-bar-runtime-targets'
import { isHostSystemDefaultSignInRequired } from '../../status-bar/accounts/use-codex-switcher-controller'
import {
  codexSystemDefaultDuplicate,
  codexSystemDefaultIsShown
} from './codex/accounts-pane-codex-system-default'
import { resolveCodexAccountRowState } from './codex/accounts-pane-codex-account-row'
import { managedProviderSummary } from './managed-provider-summary'
import { hostSystemDefaultUsageId } from '#shared/agent-accounts/host-system-default-usage'
import { indexAccountUsageObservations } from '#shared/agent-usage/rate-limits/account-usage-observations'
import type { AccountsPaneSectionModel } from './accounts-pane-types'
import { cancelAccountAddition, trackAccountAddition } from './sign-in/account-add-cancel-target'

const mocks = vi.hoisted(() => ({
  markRestart: vi.fn(),
  handleClaudeSwitch: vi.fn(() => Promise.resolve('show-confirmation'))
}))

vi.mock('@/lib/agent-session/accounts/codex/codex-session-restart', () => ({
  markLiveCodexSessionsForRestart: mocks.markRestart,
  resolveCodexRestartPromptAccountLabel: () => 'account'
}))
vi.mock('@/lib/provider-accounts/claude-account-switch-sessions', () => ({
  handleRunningClaudeSessionsAfterSwitch: mocks.handleClaudeSwitch
}))

const toastError = vi.spyOn(toast, 'error')
const toastDismiss = vi.spyOn(toast, 'dismiss')

function isZeroArgHandler(value: unknown): value is () => void {
  return typeof value === 'function' && value.length === 0
}

function getRetryToast(index = 0): { id: string | number | undefined; onClick: () => void } {
  const options = toastError.mock.calls[index]?.[1]
  const action = options?.action
  if (
    !action ||
    typeof action !== 'object' ||
    !('onClick' in action) ||
    !isZeroArgHandler(action.onClick)
  ) {
    throw new Error('Expected Try again toast action')
  }
  return { id: options.id, onClick: action.onClick }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type RosterState = {
  codexAccountsLoaded: boolean
  claudeAccountsLoaded: boolean
  rosterFailed: boolean
}

function createPane() {
  const setCodexAction = vi.fn()
  const setCodexAccounts = vi.fn()
  const setClaudeAction = vi.fn()
  const setClaudeAccounts = vi.fn()
  const accountOwner = { kind: 'local' as const }
  const accountRuntime = { runtime: 'host' as const, label: 'This device' }
  const shared = {
    settings: getDefaultSettings('/tmp'),
    accountOwner,
    accountRuntime,
    isRemoteAccountScope: false,
    fetchSettings: vi.fn(() => Promise.resolve()),
    recordFeatureInteraction: vi.fn(),
    isCurrentAccountOwner: () => true
  }
  const codex = createCodexAccountActionRunner({
    ...shared,
    codexAccounts: { accounts: [], activeAccountId: null },
    setCodexAccounts,
    setCodexAccountsLoaded: vi.fn(),
    setCodexAction
  })
  const claude = createClaudeAccountActionRunner({
    ...shared,
    claudeAccounts: { accounts: [], activeAccountId: null },
    setClaudeAccounts,
    setClaudeAction
  })
  const register = createRetryTarget('local')
  const mount = (roster: boolean | RosterState = true) =>
    register(
      { codex, claude },
      typeof roster === 'boolean'
        ? { codexAccountsLoaded: roster, claudeAccountsLoaded: roster, rosterFailed: false }
        : roster
    )
  return {
    accountOwner,
    accountRuntime,
    codex,
    claude,
    mount,
    setCodexAction,
    setCodexAccounts,
    setClaudeAction,
    setClaudeAccounts
  }
}

describe('stale sign-in retry toasts', () => {
  beforeEach(() => {
    toast.dismiss()
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('dismisses an old Codex Try again toast and ignores its click once a newer sign-in starts', async () => {
    const pane = createPane()
    const unmount = pane.mount()
    try {
      let rejectActive: ((error: Error) => void) | null = null
      const firstOp = vi.fn(() =>
        trackAccountAddition('codex', pane.accountOwner, pane.accountRuntime, () => {
          rejectActive?.(new Error(CODEX_LOGIN_CANCELLED_MESSAGE))
          return Promise.reject(new Error(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE))
        })
      )
      await pane.codex('adding', firstOp)
      const retryToast = getRetryToast()

      const second = createDeferred<CodexRateLimitAccountsState>()
      rejectActive = second.reject
      const secondOp = vi.fn(() =>
        trackAccountAddition('codex', pane.accountOwner, pane.accountRuntime, () => second.promise)
      )
      const secondRun = pane.codex('adding', secondOp)

      // Clicking the stale toast must not re-run the old attempt, cancel the newer one, or reset buttons.
      retryToast.onClick()
      await Promise.resolve()
      expect(pane.setCodexAction.mock.calls).toEqual([['adding'], ['idle'], ['adding']])
      expect(firstOp).toHaveBeenCalledTimes(1)

      const cancelLocal = vi.fn(() => Promise.resolve())
      await cancelAccountAddition('codex', cancelLocal)
      expect(cancelLocal).toHaveBeenCalledTimes(1)

      const result: CodexRateLimitAccountsState = { accounts: [], activeAccountId: 'acc-2' }
      second.resolve(result)
      await secondRun
      expect(pane.setCodexAccounts).toHaveBeenCalledWith(result)
      expect(pane.setCodexAction.mock.calls).toEqual([['adding'], ['idle'], ['adding'], ['idle']])

      retryToast.onClick()
      expect(firstOp).toHaveBeenCalledTimes(1)
      expect(toastDismiss).toHaveBeenCalledWith(retryToast.id)
    } finally {
      unmount()
    }
  })

  it('dismisses an old Claude Try again toast and ignores its click once a newer sign-in starts', async () => {
    const pane = createPane()
    const unmount = pane.mount()
    try {
      let rejectActive: ((error: Error) => void) | null = null
      const firstOp = vi.fn(() =>
        trackAccountAddition('claude', pane.accountOwner, pane.accountRuntime, () => {
          rejectActive?.(new Error('Claude sign-in was cancelled.'))
          return Promise.reject(new Error(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE))
        })
      )
      await pane.claude('adding', firstOp)
      const retryToast = getRetryToast()

      const second = createDeferred<ClaudeRateLimitAccountsState>()
      rejectActive = second.reject
      const secondOp = vi.fn(() =>
        trackAccountAddition('claude', pane.accountOwner, pane.accountRuntime, () => second.promise)
      )
      const secondRun = pane.claude('adding', secondOp)

      retryToast.onClick()
      await Promise.resolve()
      expect(pane.setClaudeAction.mock.calls).toEqual([['adding'], ['idle'], ['adding']])
      expect(firstOp).toHaveBeenCalledTimes(1)

      const result: ClaudeRateLimitAccountsState = { accounts: [], activeAccountId: 'acc-2' }
      second.resolve(result)
      await secondRun
      expect(pane.setClaudeAccounts).toHaveBeenCalledWith(result)
      expect(pane.setClaudeAction.mock.calls).toEqual([['adding'], ['idle'], ['adding'], ['idle']])

      retryToast.onClick()
      expect(firstOp).toHaveBeenCalledTimes(1)
      expect(toastDismiss).toHaveBeenCalledWith(retryToast.id)
    } finally {
      unmount()
    }
  })

  it('still retries when no newer sign-in started and drops a queued retry if one starts while loading', async () => {
    const pane = createPane()
    const unmountLoaded = pane.mount(true)
    const op = vi
      .fn()
      .mockRejectedValueOnce(new Error(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE))
      .mockResolvedValue({ accounts: [], activeAccountId: 'acc-1' })

    try {
      await pane.codex('adding', op)
      const retryClick = getRetryToast().onClick
      retryClick()
      // A duplicate click on the same toast must not run a third attempt.
      retryClick()
      await vi.waitFor(() => expect(pane.setCodexAccounts).toHaveBeenCalledTimes(1))
      expect(op).toHaveBeenCalledTimes(2)
    } finally {
      unmountLoaded()
    }

    vi.clearAllMocks()
    const pane2 = createPane()
    const unmount2 = pane2.mount(true)
    const queuedOp = vi.fn(() => Promise.reject(new Error(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)))
    await pane2.claude('reauth:a', queuedOp)
    unmount2()
    const staleClick = getRetryToast().onClick

    // Remount while loading, click old toast to queue it, then start a newer sign-in before roster loads.
    const unmountLoading = pane2.mount(false)
    staleClick()
    const newer = createDeferred<ClaudeRateLimitAccountsState>()
    const newerRun = pane2.claude('reauth:b', () => newer.promise)
    unmountLoading()

    const unmountReady = pane2.mount(true)
    try {
      expect(queuedOp).toHaveBeenCalledTimes(1)
      newer.resolve({ accounts: [], activeAccountId: 'b' })
      await newerRun
    } finally {
      unmountReady()
    }
  })

  it('still retries a loaded provider when the other provider failed to load', async () => {
    const pane = createPane()
    const unmount = pane.mount({
      codexAccountsLoaded: false,
      claudeAccountsLoaded: true,
      rosterFailed: true
    })
    const result: ClaudeRateLimitAccountsState = { accounts: [], activeAccountId: 'acc-1' }
    const op = vi
      .fn()
      .mockRejectedValueOnce(new Error(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE))
      .mockResolvedValue(result)
    try {
      await pane.claude('adding', op)
      getRetryToast().onClick()
      await vi.waitFor(() => expect(pane.setClaudeAccounts).toHaveBeenCalledWith(result))
      expect(op).toHaveBeenCalledTimes(2)
    } finally {
      unmount()
    }
  })

  it('shows the closed-early message without Try again when a newer sign-in already started', async () => {
    const pane = createPane()
    const unmount = pane.mount()
    try {
      const first = createDeferred<CodexRateLimitAccountsState>()
      const second = createDeferred<CodexRateLimitAccountsState>()
      const firstRun = pane.codex('reauth:a', () => first.promise)
      const secondRun = pane.codex('reauth:b', () => second.promise)

      first.reject(new Error(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE))
      await firstRun

      expect(toastError).toHaveBeenCalledTimes(1)
      expect(toastError.mock.calls[0]?.[0]).toBe("Codex sign-in didn't finish")
      expect(toastError.mock.calls[0]?.[1]?.action).toBeUndefined()

      second.resolve({ accounts: [], activeAccountId: 'b' })
      await secondRun
    } finally {
      unmount()
    }
  })

  it('keeps showing the toast when a retry closes early again inside the toast unmount window', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const pane = createPane()
    const unmountPane = pane.mount()
    let attempts = 0
    const op = vi.fn(
      () =>
        new Promise<never>((_, reject) => {
          attempts += 1
          setTimeout(() => reject(new Error(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)), 50)
        })
    )
    try {
      await act(async () => {
        root.render(createElement(Toaster))
      })
      const firstRun = pane.claude('adding', op)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      await firstRun
      expect(container.textContent).toContain("Claude sign-in didn't finish")

      const button = container.querySelector<HTMLButtonElement>('[data-button][data-action]')
      expect(button).not.toBeNull()
      await act(async () => {
        button?.click()
        // Retry closes early at 50ms, inside Sonner's 200ms unmount timer for the dismissed toast.
        await vi.advanceTimersByTimeAsync(500)
      })
      expect(attempts).toBe(2)
      expect(container.textContent).toContain("Claude sign-in didn't finish")
    } finally {
      await act(async () => {
        toast.dismiss()
        await vi.advanceTimersByTimeAsync(300)
        root.unmount()
      })
      container.remove()
      unmountPane()
    }
  })

  it('keeps saved and fallback WSL distro spelling in status bar groups when no accounts remain', () => {
    const hostTarget = { runtime: 'host' as const, wslDistro: null }
    const savedOnly = buildCodexStatusSwitchGroups(
      {
        accounts: [],
        activeAccountId: null,
        activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: null } }
      },
      hostTarget
    ).find((group) => group.key === 'wsl:ubuntu')
    expect(savedOnly?.label).toBe('WSL Ubuntu')
    expect(savedOnly?.runtimeTarget).toEqual({ runtime: 'wsl', wslDistro: 'Ubuntu' })

    const fallbackOnly = buildCodexStatusSwitchGroups(
      { accounts: [], activeAccountId: null, activeAccountIdsByRuntime: { host: null, wsl: {} } },
      hostTarget,
      { includeFallbackWsl: true, fallbackWslDistro: 'Ubuntu' }
    ).find((group) => group.key === 'wsl:ubuntu')
    expect(fallbackOnly?.label).toBe('WSL Ubuntu')
    expect(fallbackOnly?.runtimeTarget).toEqual({ runtime: 'wsl', wslDistro: 'Ubuntu' })

    const unnamedTarget = buildCodexStatusSwitchGroups(
      {
        accounts: [],
        activeAccountId: null,
        activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: null } }
      },
      { runtime: 'wsl', wslDistro: null }
    ).find((group) => group.key === 'wsl:ubuntu')
    expect(unnamedTarget?.label).toBe('WSL Ubuntu')
    expect(unnamedTarget?.runtimeTarget).toEqual({ runtime: 'wsl', wslDistro: 'Ubuntu' })

    const defaultKey = buildCodexStatusSwitchGroups(
      {
        accounts: [],
        activeAccountId: null,
        activeAccountIdsByRuntime: { host: null, wsl: { __default__: null } }
      },
      hostTarget
    ).find((group) => group.key === 'wsl:__default__')
    expect(defaultKey?.label).toBe('WSL default')
    expect(defaultKey?.runtimeTarget).toEqual({ runtime: 'wsl', wslDistro: null })
  })

  it('prompts for restart when clearing a WSL distro conflict to System default', async () => {
    const accounts: CodexRateLimitAccountsState['accounts'] = [
      {
        id: 'a',
        email: 'a@example.invalid',
        managedHomeRuntime: 'wsl',
        wslDistro: 'Ubuntu',
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      },
      {
        id: 'b',
        email: 'b@example.invalid',
        managedHomeRuntime: 'wsl',
        wslDistro: 'ubuntu',
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }
    ]
    const before: CodexRateLimitAccountsState = {
      accounts,
      activeAccountId: null,
      activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'a', ubuntu: 'b' } }
    }
    const after: CodexRateLimitAccountsState = {
      accounts,
      activeAccountId: null,
      activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: null, ubuntu: null } }
    }
    const runner = createCodexAccountActionRunner({
      settings: getDefaultSettings('/tmp'),
      accountOwner: { kind: 'local' },
      accountRuntime: { runtime: 'wsl', wslDistro: 'UBUNTU', label: 'WSL UBUNTU' },
      isRemoteAccountScope: false,
      fetchSettings: vi.fn(() => Promise.resolve()),
      recordFeatureInteraction: vi.fn(),
      isCurrentAccountOwner: () => true,
      codexAccounts: before,
      setCodexAccounts: vi.fn(),
      setCodexAccountsLoaded: vi.fn(),
      setCodexAction: vi.fn()
    })

    await runner('select:system', () => Promise.resolve(after), {
      runtime: 'wsl',
      wslDistro: 'UBUNTU'
    })

    expect(mocks.markRestart).toHaveBeenCalledTimes(1)
    expect(mocks.markRestart).toHaveBeenCalledWith(
      expect.objectContaining({
        nextAccountId: null,
        clearsEveryWslDistro: true,
        target: { runtime: 'wsl', wslDistro: 'UBUNTU' }
      })
    )
    expect(mocks.markRestart.mock.calls[0]?.[0]).not.toHaveProperty('previousAccountId')
    expect(getCodexStatusSelection(before, { runtime: 'wsl', wslDistro: 'UBUNTU' })).toBeUndefined()
    expect(getCodexStatusSelection(after, { runtime: 'wsl', wslDistro: 'UBUNTU' })).toBeNull()
  })
})

// Losing this either buries a broken provider under More providers or lists ones nobody uses.
describe('readingShowsLogin', () => {
  const read = (over: Partial<ProviderRateLimits>): ProviderRateLimits => ({
    provider: 'grok',
    session: null,
    weekly: null,
    updatedAt: 1_700_000_000_000,
    error: null,
    status: 'unavailable',
    ...over
  })
  const week = { usedPercent: 0, windowMinutes: 10_080, resetsAt: null, resetDescription: null }

  it.each([
    ['no read yet', null, false],
    ['first read running', read({ status: 'fetching', updatedAt: 0 }), false],
    ['signed out, by text', read({ error: 'Not signed in to Grok — run grok login' }), false],
    [
      'no key saved',
      read({ provider: 'deepseek', usageMetadata: { failureKind: 'missing-credentials' } }),
      false
    ],
    [
      'skipped without a key',
      read({ provider: 'opencode-go', usageMetadata: { apiKeyBilling: true } }),
      false
    ],
    ['usage turned off', read({ status: 'idle' }), false],
    ['numbers', read({ status: 'ok', weekly: week }), true],
    [
      'network error',
      read({ status: 'error', error: 'offline', usageMetadata: { failureKind: 'network' } }),
      true
    ],
    [
      'expired login',
      read({ status: 'error', error: 'expired', usageMetadata: { failureKind: 'stale-token' } }),
      true
    ],
    [
      'signed in without a usage number',
      read({ error: 'Grok did not report a usage percentage for this account' }),
      true
    ]
  ])('%s', (_name, limits, expected) => {
    expect(readingShowsLogin(limits)).toBe(expected)
  })
})

// A wrong answer hides the way back to a login, or offers a sign-in to someone already signed in.
describe('getClaudeCliLoginState', () => {
  const read = (over: Partial<ProviderRateLimits>): ProviderRateLimits => ({
    provider: 'claude',
    session: null,
    weekly: null,
    updatedAt: 1_700_000_000_000,
    error: null,
    status: 'error',
    ...over
  })
  const apiKey = read({
    error: 'No subscription plan — API key billing',
    usageMetadata: { failureKind: 'usage-unavailable', apiKeyBilling: true }
  })
  const ranOut = read({
    error: 'Sign in again to use this account.',
    usageMetadata: { failureKind: 'missing-credentials' }
  })
  const none = read({
    status: 'unavailable',
    error: 'No subscription plan — API key billing',
    usageMetadata: { failureKind: 'missing-credentials' }
  })

  it.each([
    ['API key', apiKey, 'present'],
    ['login that ran out', ranOut, 'expired'],
    ['no login', none, 'missing']
  ])('keeps its answer while a refresh runs: %s', (_name, reading, expected) => {
    const state = (r: ProviderRateLimits) =>
      getClaudeCliLoginState({ runtime: 'host', reading: r, needsRead: true })
    expect(state(reading)).toBe(expected)
    expect(state({ ...reading, status: 'fetching' })).toBe(expected)
  })

  it('claims neither a login nor its absence before the first read, unless an address is known', () => {
    const args = { runtime: 'host', reading: null, needsRead: true } as const
    expect(getClaudeCliLoginState(args)).toBe('unread')
    expect(getClaudeCliLoginState({ ...args, email: 'sam@example.test' })).toBe('present')
    expect(getClaudeCliLoginState({ ...args, systemDefaultNeedsSignIn: 'missing' })).toBe('missing')
    // A host with usage turned off never reads, so waiting for one would never end.
    const off = read({ status: 'unavailable', updatedAt: 0 })
    expect(getClaudeCliLoginState({ ...args, hostReading: off })).toBe('present')
  })
})

describe('cliLoginHint', () => {
  const t = (_key: string, text: string, values?: Record<string, unknown>) =>
    text.replace('{{host}}', String(values?.host))
  const model: Parameters<typeof cliLoginHint>[1] = {
    accountRuntime: { runtime: 'wsl', wslDistro: 'Ubuntu', label: 'WSL Ubuntu' },
    accountRuntimeSentenceLabel: 'WSL Ubuntu',
    isRemoteAccountScope: false,
    claudeAccounts: { accounts: [], activeAccountId: null },
    codexAccounts: { accounts: [], activeAccountId: null }
  }

  it('does not claim a login is unsaved where that is unknown', () => {
    expect(cliLoginHint('codex', model, false, t)).toBe('Login on WSL Ubuntu')
    const here: typeof model = {
      ...model,
      accountRuntime: { runtime: 'host', label: 'This device' }
    }
    expect(cliLoginHint('claude', here, 'unread', t)).toBe("This machine's login")
    expect(cliLoginHint('claude', here, false, t)).toBe("This machine's login, not saved in Orca")
  })
})

// Waiting for an answer that never comes hides an existing login for good.
it.each(['ends without an answer', 'fails'])(
  'stops waiting when the requested read %s',
  async (how) => {
    const { promise, resolve, reject } = createDeferred<void>()
    const read = vi.fn(() => promise)
    let waits: boolean | undefined
    const Probe = () => {
      waits = useRequestedRead(true, read)
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Probe)))
    expect(waits).toBe(true)
    await act(async () => (how === 'fails' ? reject(new Error('offline')) : resolve()))
    expect(waits).toBe(false)
    expect(read).toHaveBeenCalledTimes(1)
    await act(async () => root.unmount())
  }
)

describe('duplicate Codex CLI login hiding and merging', () => {
  const hostTarget = { runtime: 'host' as const, wslDistro: null }
  const savedWork: CodexRateLimitAccountsState['accounts'][number] = {
    id: 'work',
    email: 'work@example.test',
    managedHomeRuntime: 'host',
    wslDistro: null,
    providerAccountId: 'acct-work',
    workspaceLabel: 'Personal (Pro)',
    workspaceAccountId: 'acct-work',
    createdAt: 1,
    updatedAt: 20,
    lastAuthenticatedAt: 20
  }
  const savedPersonal: CodexRateLimitAccountsState['accounts'][number] = {
    id: 'personal',
    email: 'personal@example.test',
    managedHomeRuntime: 'host',
    wslDistro: null,
    providerAccountId: 'acct-personal',
    workspaceLabel: 'Team',
    workspaceAccountId: 'acct-personal',
    createdAt: 1,
    updatedAt: 10,
    lastAuthenticatedAt: 10
  }
  const matchingSystemDefault = {
    hasAuth: true,
    authKind: 'oauth' as const,
    email: 'work@example.test',
    providerAccountId: 'acct-work',
    workspaceLabel: 'Personal (Pro)',
    workspaceAccountId: 'acct-work'
  }

  it('preserves runtime systemDefault when resolving local Codex status account state', () => {
    const settings = {
      ...getDefaultSettings('/tmp'),
      codexManagedAccounts: [
        {
          ...savedWork,
          managedHomePath: '/tmp/work'
        }
      ],
      activeCodexManagedAccountId: 'work',
      activeCodexManagedAccountIdsByRuntime: { host: 'work', wsl: {} }
    }
    const runtimeState: CodexRateLimitAccountsState = {
      accounts: [savedWork],
      activeAccountId: 'work',
      systemDefault: matchingSystemDefault
    }

    const resolved = resolveCodexStatusAccountState(settings, runtimeState, null)
    expect(resolved.systemDefault).toEqual(matchingSystemDefault)
  })

  it('omits the duplicate Codex CLI login row from status bar usage groups by default and reveals it when toggled', () => {
    const state: CodexRateLimitAccountsState = {
      accounts: [savedWork, savedPersonal],
      activeAccountId: 'personal',
      activeAccountIdsByRuntime: { host: 'personal', wsl: {} },
      systemDefault: matchingSystemDefault
    }

    const hiddenTargets = buildCodexStatusSwitchGroups(state, hostTarget)[0]?.targets ?? []
    expect(hiddenTargets.map((target) => target.id)).toEqual(['work', 'personal'])
    expect(hiddenTargets[0]).toMatchObject({
      id: 'work',
      active: false,
      alsoSystemDefault: true
    })
    expect(hiddenTargets[1]).toMatchObject({ id: 'personal', active: true })

    const shownTargets =
      buildCodexStatusSwitchGroups(state, hostTarget, { showDuplicateCliLogin: true })[0]
        ?.targets ?? []
    expect(shownTargets.map((target) => target.id)).toEqual([null, 'work', 'personal'])
    expect(shownTargets[1]?.alsoSystemDefault).toBeUndefined()

    const signInErrorTargets =
      buildCodexStatusSwitchGroups(state, hostTarget, { systemDefaultNeedsSignIn: true })[0]
        ?.targets ?? []
    expect(signInErrorTargets.map((target) => target.id)).toEqual([null, 'work', 'personal'])
  })

  it('keeps active status and live usage attached when the hidden duplicate Codex CLI login is active', () => {
    const state: CodexRateLimitAccountsState = {
      accounts: [savedWork, savedPersonal],
      activeAccountId: null,
      activeAccountIdsByRuntime: { host: null, wsl: {} },
      systemDefault: matchingSystemDefault
    }
    const targets = buildCodexStatusSwitchGroups(state, hostTarget)[0]?.targets ?? []
    expect(targets.map((target) => target.id)).toEqual(['work', 'personal'])
    expect(targets[0]).toMatchObject({
      id: 'work',
      active: true,
      alsoSystemDefault: true,
      systemDefaultActive: true
    })
    expect(targets[1]).toMatchObject({ id: 'personal', active: false })

    const liveReading: ProviderRateLimits = {
      provider: 'codex',
      session: { usedPercent: 25, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt: 1_700_000_000_000,
      error: null,
      status: 'ok',
      usageMetadata: { readingAccount: { accountId: null, runtime: 'host', wslDistro: null } }
    }
    const live = findLiveUsage(targets, liveReading)
    expect(live.target?.id).toBe('work')
    expect(live.limits).toBe(liveReading)
  })

  it('hides the duplicate Codex CLI login row in Settings by default and reveals it when toggled', () => {
    const t = (_key: string, text: string, values?: Record<string, unknown>) =>
      text.replace('{{agent}}', String(values?.agent ?? ''))
    const noop = () => {}
    const asyncNoop = async () => {}
    const makeModel = (
      overrides: Partial<AccountsPaneSectionModel> = {}
    ): AccountsPaneSectionModel => ({
      settings: getDefaultSettings('/tmp'),
      accountOwner: { kind: 'local' },
      updateSettings: noop,
      updateSettingsOrThrow: asyncNoop,
      searchQuery: '',
      recordFeatureInteraction: noop,
      wslSupportedPlatform: false,
      wslAvailable: false,
      wslDistros: [],
      wslCapabilitiesLoading: false,
      localAccountRuntime: { runtime: 'host', label: 'This device' },
      localAccountRuntimeSentenceLabel: 'this device',
      isRemoteAccountScope: false,
      remoteServerName: null,
      accountRuntime: { runtime: 'host', label: 'This device' },
      accountRuntimeSentenceLabel: 'this device',
      accountRuntimeUnavailable: false,
      accountVisibilityOptions: { remoteOwner: false, ownerPlatform: 'darwin' },
      claudeAccounts: { accounts: [], activeAccountId: null },
      claudeAction: 'idle',
      visibleClaudeAccounts: [],
      claudeAccountsLoaded: true,
      systemClaudeActive: false,
      setRemoveClaudeTarget: noop,
      setRenameTarget: noop,
      renameAccount: asyncNoop,
      renamingAccountKeys: new Set<string>(),
      runClaudeAccountAction: asyncNoop,
      codexAccounts: {
        accounts: [savedWork, savedPersonal],
        activeAccountId: 'personal',
        activeAccountIdsByRuntime: { host: 'personal', wsl: {} },
        systemDefault: matchingSystemDefault
      },
      codexAction: 'idle',
      visibleCodexAccounts: [savedWork, savedPersonal],
      activeCodexAccountId: 'personal',
      codexAccountsLoaded: true,
      claudeAccountUsage: new Map(),
      codexAccountUsage: new Map(),
      codexRateLimits: null,
      codexRateLimitTarget: { runtime: 'host', wslDistro: null },
      codexConfigSync: null,
      codexConfigSyncWarning: null,
      systemCodexActive: false,
      systemCodexIdentity: matchingSystemDefault,
      systemCodexNeedsSignIn: false,
      systemCodexMissingSignIn: false,
      activeCodexAuthWarning: null,
      setRemoveCodexTarget: noop,
      runCodexAccountAction: asyncNoop,
      recordOpenCodeSettingEdit: noop,
      showDuplicateCodexCliLogin: false,
      ...overrides
    })

    expect(codexSystemDefaultIsShown(makeModel())).toBe(false)
    expect(codexSystemDefaultIsShown(makeModel({ showDuplicateCodexCliLogin: true }))).toBe(true)
    expect(codexSystemDefaultIsShown(makeModel({ systemCodexNeedsSignIn: true }))).toBe(true)

    const activeSystemModel = makeModel({
      codexAccounts: {
        accounts: [savedWork, savedPersonal],
        activeAccountId: null,
        activeAccountIdsByRuntime: { host: null, wsl: {} },
        systemDefault: matchingSystemDefault
      },
      activeCodexAccountId: null,
      systemCodexActive: true
    })
    expect(codexSystemDefaultIsShown(activeSystemModel)).toBe(false)
    expect(managedProviderSummary(activeSystemModel, 'codex', t).current).toBe('work@example.test')
    expect(
      managedProviderSummary({ ...activeSystemModel, showDuplicateCodexCliLogin: true }, 'codex', t)
        .current
    ).toBe('Codex CLI login')
  })

  it('uses the active CLI slot usage, auth state, and workspace-label plan guard on a merged row', () => {
    const noop = () => {}
    const asyncNoop = async () => {}
    const makeReading = (
      accountId: string | null,
      usedPercent: number,
      overrides: Partial<ProviderRateLimits> = {}
    ): ProviderRateLimits => ({
      provider: 'codex',
      planType: 'pro',
      session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt: 1_700_000_000_000,
      error: null,
      status: 'ok',
      usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } },
      ...overrides
    })

    const savedUsage20 = makeReading('work', 20)
    const cliUsage80 = makeReading(null, 80, { planType: 'pro' })
    const savedAuthError = makeReading('work', 0, {
      session: null,
      status: 'error',
      error: 'token_revoked'
    })

    const makeModel = (
      usage: ReturnType<typeof indexAccountUsageObservations<ProviderRateLimits>>
    ): AccountsPaneSectionModel => ({
      settings: getDefaultSettings('/tmp'),
      accountOwner: { kind: 'local' },
      updateSettings: noop,
      updateSettingsOrThrow: asyncNoop,
      searchQuery: '',
      recordFeatureInteraction: noop,
      wslSupportedPlatform: false,
      wslAvailable: false,
      wslDistros: [],
      wslCapabilitiesLoading: false,
      localAccountRuntime: { runtime: 'host', label: 'This device' },
      localAccountRuntimeSentenceLabel: 'this device',
      isRemoteAccountScope: false,
      remoteServerName: null,
      accountRuntime: { runtime: 'host', label: 'This device' },
      accountRuntimeSentenceLabel: 'this device',
      accountRuntimeUnavailable: false,
      accountVisibilityOptions: { remoteOwner: false, ownerPlatform: 'darwin' },
      claudeAccounts: { accounts: [], activeAccountId: null },
      claudeAction: 'idle',
      visibleClaudeAccounts: [],
      claudeAccountsLoaded: true,
      systemClaudeActive: false,
      setRemoveClaudeTarget: noop,
      setRenameTarget: noop,
      renameAccount: asyncNoop,
      renamingAccountKeys: new Set<string>(),
      runClaudeAccountAction: asyncNoop,
      codexAccounts: {
        accounts: [savedWork, savedPersonal],
        activeAccountId: null,
        activeAccountIdsByRuntime: { host: null, wsl: {} },
        systemDefault: matchingSystemDefault
      },
      codexAction: 'idle',
      visibleCodexAccounts: [savedWork, savedPersonal],
      activeCodexAccountId: null,
      codexAccountsLoaded: true,
      claudeAccountUsage: new Map(),
      codexAccountUsage: usage,
      codexRateLimits: cliUsage80,
      codexRateLimitTarget: { runtime: 'host', wslDistro: null },
      codexConfigSync: null,
      codexConfigSyncWarning: null,
      systemCodexActive: true,
      systemCodexIdentity: matchingSystemDefault,
      systemCodexNeedsSignIn: false,
      systemCodexMissingSignIn: false,
      activeCodexAuthWarning: null,
      setRemoveCodexTarget: noop,
      runCodexAccountAction: asyncNoop,
      recordOpenCodeSettingEdit: noop,
      showDuplicateCodexCliLogin: false
    })

    // Prefer active CLI usage (80%) over stale saved usage (20%) when merged and CLI is active.
    const bothUsage = indexAccountUsageObservations(cliUsage80, [
      { accountId: 'work', rateLimits: savedUsage20 }
    ])
    const mergedWithBoth = resolveCodexAccountRowState(savedWork, makeModel(bothUsage), false, true)
    expect(mergedWithBoth.effectiveActive).toBe(true)
    expect(mergedWithBoth.canSelect).toBe(false)
    expect(mergedWithBoth.reading?.session?.usedPercent).toBe(80)
    // savedWork has workspaceLabel: 'Personal (Pro)', which already names a plan -> suppress duplicate plan.
    expect(mergedWithBoth.plan).toBeNull()

    // Non-plan workspaceLabel still surfaces the active CLI plan.
    const teamAccount = { ...savedWork, workspaceLabel: 'Acme' }
    const mergedTeam = resolveCodexAccountRowState(teamAccount, makeModel(bothUsage), false, true)
    expect(mergedTeam.plan).toBe('Pro')

    // Saved-account auth error must not suppress healthy active CLI usage on the merged row.
    const erroredSavedUsage = indexAccountUsageObservations(cliUsage80, [
      { accountId: 'work', rateLimits: savedAuthError }
    ])
    const mergedHealthyCli = resolveCodexAccountRowState(
      savedWork,
      makeModel(erroredSavedUsage),
      false,
      true
    )
    expect(mergedHealthyCli.needsSignIn).toBe(false)
    expect(mergedHealthyCli.reading?.session?.usedPercent).toBe(80)

    // When not mergedActiveSystem, saved-account reading and auth state remain authoritative.
    const unmergedHealthy = resolveCodexAccountRowState(
      savedWork,
      makeModel(bothUsage),
      false,
      false
    )
    expect(unmergedHealthy.needsSignIn).toBe(false)
    expect(unmergedHealthy.reading?.session?.usedPercent).toBe(20)

    const unmergedErrored = resolveCodexAccountRowState(
      savedWork,
      makeModel(erroredSavedUsage),
      false,
      false
    )
    expect(unmergedErrored.needsSignIn).toBe(true)
    expect(unmergedErrored.reading).toBeNull()
  })

  it('uses the same display-ordered duplicate account in managedProviderSummary and expanded rows', () => {
    const t = (_key: string, text: string) => text
    const noop = () => {}
    const asyncNoop = async () => {}
    const first: CodexRateLimitAccountsState['accounts'][number] = {
      ...savedWork,
      id: 'dup-a',
      displayName: 'Alpha'
    }
    const second: CodexRateLimitAccountsState['accounts'][number] = {
      ...savedWork,
      id: 'dup-b',
      displayName: 'Beta'
    }
    const model: AccountsPaneSectionModel = {
      settings: getDefaultSettings('/tmp'),
      accountOrder: { value: { codex: ['dup-b', 'dup-a'] } },
      accountOwner: { kind: 'local' },
      updateSettings: noop,
      updateSettingsOrThrow: asyncNoop,
      searchQuery: '',
      recordFeatureInteraction: noop,
      wslSupportedPlatform: false,
      wslAvailable: false,
      wslDistros: [],
      wslCapabilitiesLoading: false,
      localAccountRuntime: { runtime: 'host', label: 'This device' },
      localAccountRuntimeSentenceLabel: 'this device',
      isRemoteAccountScope: false,
      remoteServerName: null,
      accountRuntime: { runtime: 'host', label: 'This device' },
      accountRuntimeSentenceLabel: 'this device',
      accountRuntimeUnavailable: false,
      accountVisibilityOptions: { remoteOwner: false, ownerPlatform: 'darwin' },
      claudeAccounts: { accounts: [], activeAccountId: null },
      claudeAction: 'idle',
      visibleClaudeAccounts: [],
      claudeAccountsLoaded: true,
      systemClaudeActive: false,
      setRemoveClaudeTarget: noop,
      setRenameTarget: noop,
      renameAccount: asyncNoop,
      renamingAccountKeys: new Set<string>(),
      runClaudeAccountAction: asyncNoop,
      codexAccounts: {
        accounts: [first, second],
        activeAccountId: null,
        activeAccountIdsByRuntime: { host: null, wsl: {} },
        systemDefault: matchingSystemDefault
      },
      codexAction: 'idle',
      visibleCodexAccounts: [first, second],
      activeCodexAccountId: null,
      codexAccountsLoaded: true,
      claudeAccountUsage: new Map(),
      codexAccountUsage: new Map(),
      codexRateLimits: null,
      codexRateLimitTarget: { runtime: 'host', wslDistro: null },
      codexConfigSync: null,
      codexConfigSyncWarning: null,
      systemCodexActive: true,
      systemCodexIdentity: matchingSystemDefault,
      systemCodexNeedsSignIn: false,
      systemCodexMissingSignIn: false,
      activeCodexAuthWarning: null,
      setRemoveCodexTarget: noop,
      runCodexAccountAction: asyncNoop,
      recordOpenCodeSettingEdit: noop,
      showDuplicateCodexCliLogin: false
    }

    expect(codexSystemDefaultDuplicate(model).duplicateAccount?.id).toBe('dup-b')
    expect(managedProviderSummary(model, 'codex', t).current).toBe('Beta')
  })

  it('keeps the CLI row visible when usage reports unavailable missing-credentials before roster reload', () => {
    const noop = () => {}
    const asyncNoop = async () => {}
    const missingCredsReading: ProviderRateLimits = {
      provider: 'codex',
      session: null,
      weekly: null,
      updatedAt: 1_700_000_000_000,
      error: 'Not signed in',
      status: 'unavailable',
      usageMetadata: {
        failureKind: 'missing-credentials',
        signedOutAt: 1_700_000_000_000,
        readingAccount: { accountId: null, runtime: 'host', wslDistro: null }
      }
    }
    const state: CodexRateLimitAccountsState = {
      accounts: [savedWork, savedPersonal],
      activeAccountId: 'personal',
      activeAccountIdsByRuntime: { host: 'personal', wsl: {} },
      systemDefault: matchingSystemDefault
    }
    const systemUsageId = hostSystemDefaultUsageId('codex', hostTarget)
    expect(systemUsageId).not.toBeNull()

    // Status bar switcher detects inactive missing-credentials reading on host system default.
    expect(
      isHostSystemDefaultSignInRequired(
        {
          provider: 'codex',
          session: null,
          weekly: null,
          updatedAt: 1_700_000_000_000,
          error: null,
          status: 'ok'
        },
        state,
        hostTarget,
        [
          {
            accountId: systemUsageId!,
            rateLimits: missingCredsReading,
            updatedAt: 1_700_000_000_000,
            isFetching: false
          }
        ]
      )
    ).toBe(true)

    // Status bar switcher also detects live missing-credentials reading attributed to host system default.
    expect(isHostSystemDefaultSignInRequired(missingCredsReading, state, hostTarget, [])).toBe(true)

    // Settings duplicate gate keeps the CLI row visible when its observed reading has missing-credentials.
    const settingsUsage = indexAccountUsageObservations(missingCredsReading, [])
    const settingsModel: AccountsPaneSectionModel = {
      settings: getDefaultSettings('/tmp'),
      accountOwner: { kind: 'local' },
      updateSettings: noop,
      updateSettingsOrThrow: asyncNoop,
      searchQuery: '',
      recordFeatureInteraction: noop,
      wslSupportedPlatform: false,
      wslAvailable: false,
      wslDistros: [],
      wslCapabilitiesLoading: false,
      localAccountRuntime: { runtime: 'host', label: 'This device' },
      localAccountRuntimeSentenceLabel: 'this device',
      isRemoteAccountScope: false,
      remoteServerName: null,
      accountRuntime: { runtime: 'host', label: 'This device' },
      accountRuntimeSentenceLabel: 'this device',
      accountRuntimeUnavailable: false,
      accountVisibilityOptions: { remoteOwner: false, ownerPlatform: 'darwin' },
      claudeAccounts: { accounts: [], activeAccountId: null },
      claudeAction: 'idle',
      visibleClaudeAccounts: [],
      claudeAccountsLoaded: true,
      systemClaudeActive: false,
      setRemoveClaudeTarget: noop,
      setRenameTarget: noop,
      renameAccount: asyncNoop,
      renamingAccountKeys: new Set<string>(),
      runClaudeAccountAction: asyncNoop,
      codexAccounts: state,
      codexAction: 'idle',
      visibleCodexAccounts: [savedWork, savedPersonal],
      activeCodexAccountId: 'personal',
      codexAccountsLoaded: true,
      claudeAccountUsage: new Map(),
      codexAccountUsage: settingsUsage,
      codexRateLimits: null,
      codexRateLimitTarget: { runtime: 'host', wslDistro: null },
      codexConfigSync: null,
      codexConfigSyncWarning: null,
      systemCodexActive: false,
      systemCodexIdentity: matchingSystemDefault,
      systemCodexNeedsSignIn: false,
      systemCodexMissingSignIn: false,
      activeCodexAuthWarning: null,
      setRemoveCodexTarget: noop,
      runCodexAccountAction: asyncNoop,
      recordOpenCodeSettingEdit: noop,
      showDuplicateCodexCliLogin: false
    }

    expect(codexSystemDefaultDuplicate(settingsModel).hideSystemDefaultRow).toBe(false)
    expect(codexSystemDefaultIsShown(settingsModel)).toBe(true)
  })
})

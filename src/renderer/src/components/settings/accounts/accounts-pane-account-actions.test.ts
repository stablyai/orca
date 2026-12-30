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
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE } from '../../../../../shared/agent-accounts/claude/claude-sign-in-link'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import {
  createClaudeAccountActionRunner,
  createCodexAccountActionRunner,
  createRetryTarget
} from './accounts-pane-account-actions'
import { readingShowsLogin } from './account-provider'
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

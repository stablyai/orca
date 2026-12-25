import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import {
  CODEX_LOGIN_CANCELLED_MESSAGE,
  CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE
} from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE } from '../../../../../shared/agent-accounts/claude/claude-sign-in-link'
import {
  createClaudeAccountActionRunner,
  createCodexAccountActionRunner,
  createRetryTarget
} from './accounts-pane-account-actions'
import { cancelAccountAddition, trackAccountAddition } from './sign-in/account-add-cancel-target'

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  toastDismiss: vi.fn(),
  markRestart: vi.fn(),
  handleClaudeSwitch: vi.fn(() => Promise.resolve('show-confirmation'))
}))

vi.mock('sonner', () => ({
  toast: { error: mocks.toastError, info: mocks.toastInfo, dismiss: mocks.toastDismiss }
}))
vi.mock('@/lib/agent-session/accounts/codex/codex-session-restart', () => ({
  markLiveCodexSessionsForRestart: mocks.markRestart,
  resolveCodexRestartPromptAccountLabel: () => 'account'
}))
vi.mock('@/lib/provider-accounts/claude-account-switch-sessions', () => ({
  handleRunningClaudeSessionsAfterSwitch: mocks.handleClaudeSwitch
}))

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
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
  const mount = (loaded = true) =>
    register(
      { codex, claude },
      { codexAccountsLoaded: loaded, claudeAccountsLoaded: loaded, rosterFailed: false }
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
  beforeEach(() => vi.clearAllMocks())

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
      expect(mocks.toastError).toHaveBeenCalledTimes(1)
      const toastOptions = mocks.toastError.mock.calls[0][1]
      expect(toastOptions.id).toBe('account-sign-in-retry:codex')

      const second = createDeferred<{ accounts: []; activeAccountId: string }>()
      rejectActive = second.reject
      const secondOp = vi.fn(() =>
        trackAccountAddition('codex', pane.accountOwner, pane.accountRuntime, () => second.promise)
      )
      const secondRun = pane.codex('adding', secondOp)

      // Starting a newer sign-in dismisses the stale toast immediately.
      expect(mocks.toastDismiss).toHaveBeenCalledWith('account-sign-in-retry:codex')
      expect(pane.setCodexAction.mock.calls).toEqual([['adding'], ['idle'], ['adding']])

      // Clicking the stale toast must not re-run the old attempt, cancel the newer one, or reset buttons.
      toastOptions.action.onClick()
      expect(firstOp).toHaveBeenCalledTimes(1)
      expect(pane.setCodexAction.mock.calls).toEqual([['adding'], ['idle'], ['adding']])

      const cancelLocal = vi.fn(() => Promise.resolve())
      await cancelAccountAddition('codex', cancelLocal)
      expect(cancelLocal).toHaveBeenCalledTimes(1)

      const result = { accounts: [] as [], activeAccountId: 'acc-2' }
      second.resolve(result)
      await secondRun
      expect(pane.setCodexAccounts).toHaveBeenCalledWith(result)
      expect(pane.setCodexAction.mock.calls).toEqual([['adding'], ['idle'], ['adding'], ['idle']])

      // Clicking the stale toast even after the newer sign-in finishes must still do nothing.
      toastOptions.action.onClick()
      expect(firstOp).toHaveBeenCalledTimes(1)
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
      expect(mocks.toastError).toHaveBeenCalledTimes(1)
      const toastOptions = mocks.toastError.mock.calls[0][1]
      expect(toastOptions.id).toBe('account-sign-in-retry:claude')

      const second = createDeferred<{ accounts: []; activeAccountId: string }>()
      rejectActive = second.reject
      const secondOp = vi.fn(() =>
        trackAccountAddition('claude', pane.accountOwner, pane.accountRuntime, () => second.promise)
      )
      const secondRun = pane.claude('adding', secondOp)

      expect(mocks.toastDismiss).toHaveBeenCalledWith('account-sign-in-retry:claude')
      expect(pane.setClaudeAction.mock.calls).toEqual([['adding'], ['idle'], ['adding']])

      toastOptions.action.onClick()
      expect(firstOp).toHaveBeenCalledTimes(1)
      expect(pane.setClaudeAction.mock.calls).toEqual([['adding'], ['idle'], ['adding']])

      const result = { accounts: [] as [], activeAccountId: 'acc-2' }
      second.resolve(result)
      await secondRun
      expect(pane.setClaudeAccounts).toHaveBeenCalledWith(result)
      expect(pane.setClaudeAction.mock.calls).toEqual([['adding'], ['idle'], ['adding'], ['idle']])

      toastOptions.action.onClick()
      expect(firstOp).toHaveBeenCalledTimes(1)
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
      const retryClick = mocks.toastError.mock.calls[0][1].action.onClick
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
    const staleClick = mocks.toastError.mock.calls[0][1].action.onClick

    // Remount while loading, click old toast to queue it, then start a newer sign-in before roster loads.
    const unmountLoading = pane2.mount(false)
    staleClick()
    const newer = createDeferred<{ accounts: []; activeAccountId: string }>()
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
})

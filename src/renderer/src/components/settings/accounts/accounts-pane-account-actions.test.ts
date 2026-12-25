import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import {
  CODEX_LOGIN_CANCELLED_MESSAGE,
  CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE as codexMessage
} from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE as claudeMessage } from '../../../../../shared/agent-accounts/claude/claude-sign-in-link'
import {
  createClaudeAccountActionRunner,
  createCodexAccountActionRunner,
  createRetryTarget
} from './accounts-pane-account-actions'
import { i18n } from '@/i18n/i18n'
import {
  getClaudeOnboardingSignInErrorDescription as claudeError,
  getCodexOnboardingSignInErrorDescription as codexError,
  isClaudeSignInClosedEarly as claudeClosed,
  isCodexSignInClosedEarly as codexClosed
} from '@/lib/provider-accounts/provider-account-action-errors'

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  markRestart: vi.fn(),
  handleClaudeSwitch: vi.fn(() => Promise.resolve('show-confirmation'))
}))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError, info: mocks.toastInfo } }))
vi.mock('@/lib/agent-session/accounts/codex/codex-session-restart', () => ({
  markLiveCodexSessionsForRestart: mocks.markRestart,
  resolveCodexRestartPromptAccountLabel: () => 'account'
}))
vi.mock('@/lib/provider-accounts/claude-account-switch-sessions', () => ({
  handleRunningClaudeSessionsAfterSwitch: mocks.handleClaudeSwitch
}))

function pane(label: string | null, activeAccountId: string | null = null) {
  const setCodexAction = vi.fn()
  const setCodexAccounts = vi.fn()
  const isCurrentAccountOwner = vi.fn(() => true)
  const context = {
    settings: getDefaultSettings('/tmp'),
    accountOwner:
      label === null ? { kind: 'local' } : { kind: 'environment', environmentId: 'paired' },
    accountRuntime: { runtime: 'host', label: label ?? 'This device' },
    isRemoteAccountScope: label !== null,
    codexAccounts: { accounts: [], activeAccountId },
    setCodexAccounts,
    setCodexAccountsLoaded: vi.fn(),
    setCodexAction,
    fetchSettings: vi.fn(),
    recordFeatureInteraction: vi.fn(),
    isCurrentAccountOwner
  } satisfies Parameters<typeof createCodexAccountActionRunner>[0]
  const run = createCodexAccountActionRunner(context)
  const setClaudeAccounts = vi.fn()
  const claudeContext = {
    ...context,
    claudeAccounts: { accounts: [], activeAccountId },
    setClaudeAccounts,
    setClaudeAction: vi.fn()
  }
  const claude = createClaudeAccountActionRunner(claudeContext)
  const register = createRetryTarget('local')
  const mount = (loading?: 'codex' | 'claude') => {
    const empty = { accounts: [], activeAccountId: null }
    return register(
      {
        codex:
          loading === 'codex'
            ? createCodexAccountActionRunner({ ...context, codexAccounts: empty })
            : run,
        claude:
          loading === 'claude'
            ? createClaudeAccountActionRunner({ ...claudeContext, claudeAccounts: empty })
            : claude
      },
      {
        codexAccountsLoaded: loading !== 'codex',
        claudeAccountsLoaded: loading !== 'claude',
        rosterFailed: false
      }
    )
  }
  return { ...context, run, claude, mount, setClaudeAccounts }
}

describe('Account failure toasts', () => {
  beforeEach(() => vi.clearAllMocks())

  it.each([true, false])(
    'names the original server on Add failure (still selected: %s)',
    async (stillSelected) => {
      const { run, setCodexAction, setCodexAccounts, isCurrentAccountOwner } = pane('m4-air')
      const description =
        'Remove model_provider from ~/.codex/config.toml before adding an OAuth account.'
      const pending = run('adding', () => Promise.reject(new Error(description)))
      isCurrentAccountOwner.mockReturnValue(stillSelected)
      await pending

      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
        'Could not add a Codex account on m4-air.',
        { description }
      )
      expect(setCodexAction.mock.calls).toEqual([['adding'], ['idle']])
      expect(setCodexAccounts).not.toHaveBeenCalled()
      expect(mocks.markRestart).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['the remote server', 'adding', 'Could not add a Codex account on the remote server.'],
    [null, 'adding', 'Codex account update failed.'],
    ['m4-air', 'reauth:account', 'Codex account update failed.']
  ] as const)('reports a connection failure on %s for %s', async (label, action, title) => {
    await pane(label).run(action, () => Promise.reject(new Error('Connection lost.')))
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(title, {
      description: 'Connection lost.'
    })
  })

  it('keeps cancelled remote sign-ins silent', async () => {
    await pane('m4-air').run('adding', () =>
      Promise.reject(new Error(CODEX_LOGIN_CANCELLED_MESSAGE))
    )
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  const result = { accounts: [], activeAccountId: 'c' }
  const failedAdd = (message: string) =>
    vi.fn().mockRejectedValueOnce(new Error(message)).mockResolvedValue(result)

  it('routes retry through the remounted pane with its live active account', async () => {
    const retired = pane(null, 'a')
    const add = failedAdd(codexMessage)
    const unmount = retired.mount()
    await retired.run('adding', add)
    unmount()
    const retry = mocks.toastError.mock.calls[0][1].action.onClick
    retry()
    expect(add).toHaveBeenCalledOnce()
    const live = pane(null, 'b')
    const stopLoading = live.mount('codex')
    retry()
    expect(add).toHaveBeenCalledOnce()
    stopLoading()
    const dispose = live.mount()
    expect(add).toHaveBeenCalledTimes(2)
    retry()
    expect(add).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(live.setCodexAccounts).toHaveBeenCalledWith(result))
    expect(live.setCodexAction.mock.calls).toEqual([['adding'], ['idle']])
    dispose()
    expect(retired.setCodexAccounts).not.toHaveBeenCalled()
    expect(mocks.markRestart).toHaveBeenCalledWith(
      expect.objectContaining({ previousAccountId: 'b', nextAccountId: 'c' })
    )
  })

  it('passes the current Claude account to session handling after a remount', async () => {
    const retired = pane(null, 'a')
    const unmount = retired.mount()
    const add = failedAdd(claudeMessage)
    await retired.claude('adding', add)
    unmount()
    const live = pane(null, 'b')
    const stopLoading = live.mount('claude')
    mocks.toastError.mock.calls[0][1].action.onClick()
    expect(add).toHaveBeenCalledOnce()
    stopLoading()
    const dispose = live.mount()
    await vi.waitFor(() => expect(mocks.handleClaudeSwitch).toHaveBeenCalledOnce())
    expect(mocks.handleClaudeSwitch.mock.calls[0]).toMatchObject([
      { before: { accountId: 'b' }, after: { accountId: 'c' } }
    ])
    dispose()
    expect(live.setClaudeAccounts).toHaveBeenCalledWith(result)
    expect(retired.setClaudeAccounts).not.toHaveBeenCalled()
  })

  it('lets a reopened pane start actions while an abandoned sign-in is pending', async () => {
    const [retired, live, op] = [
      pane(null, 'a'),
      pane(null, 'a'),
      vi.fn().mockResolvedValue(result)
    ]
    void retired.run('reauth:a', () => new Promise(() => {}))
    void retired.claude('reauth:a', () => new Promise(() => {}))
    await Promise.all([live.run('reauth:a', op), live.claude('reauth:a', op)])
    expect(op).toHaveBeenCalledTimes(2)
    expect(live.setCodexAction.mock.calls).toEqual([['reauth:a'], ['idle']])
  })

  it('recognizes closed sign-ins across IPC wrappers before localizing', async () => {
    const path = 'auto.components.settings.accountsPaneActionErrors'
    i18n.addResource('x-pseudo', 'translation', `${path}.codexSignInClosedEarly`, '[Codex]')
    i18n.addResource('x-pseudo', 'translation', `${path}.claudeSignInClosedEarly`, '[Claude]')
    try {
      await i18n.changeLanguage('x-pseudo')
      for (const [provider, message, matches, describeError] of [
        ['Codex', codexMessage, codexClosed, codexError],
        ['Claude', claudeMessage, claudeClosed, claudeError]
      ] as const) {
        const channel = `${provider.toLowerCase()}Accounts:add`
        for (const prefix of [
          '',
          `Error invoking remote method '${channel}': Error: `,
          `Error occurred in handler for '${channel}': Error: `
        ]) {
          const error = new Error(prefix + message)
          expect(matches(error)).toBe(true)
          expect(describeError(error)).toBe(`[${provider}]`)
        }
        expect(matches(new Error('Connection failed'))).toBe(false)
      }
    } finally {
      await i18n.changeLanguage('en')
      i18n.removeResourceBundle('x-pseudo', 'translation')
    }
  })
})

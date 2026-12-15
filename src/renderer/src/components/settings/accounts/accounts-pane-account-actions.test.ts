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
  registerAccountRunners
} from './accounts-pane-account-actions'
import { i18n } from '@/i18n/i18n'
import {
  getClaudeOnboardingSignInErrorDescription,
  getCodexOnboardingSignInErrorDescription,
  isClaudeSignInClosedEarly,
  isCodexSignInClosedEarly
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
  const context: Parameters<typeof createCodexAccountActionRunner>[0] = {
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
  }
  const run = createCodexAccountActionRunner(context)
  const setClaudeAccounts = vi.fn()
  const claude = createClaudeAccountActionRunner({
    ...context,
    claudeAccounts: { accounts: [], activeAccountId },
    setClaudeAccounts,
    setClaudeAction: vi.fn()
  })
  const mount = () => registerAccountRunners('local', { codex: run, claude })
  return {
    run,
    claude,
    mount,
    setClaudeAccounts,
    setCodexAction,
    setCodexAccounts,
    isCurrentAccountOwner
  }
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
    const add = failedAdd(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE)
    const unmount = retired.mount()
    await retired.run('adding', add)
    unmount()
    const retry = mocks.toastError.mock.calls[0][1].action.onClick
    retry()
    expect(add).toHaveBeenCalledOnce()
    const live = pane(null, 'b')
    const dispose = live.mount()
    const pending = live.run('adding', async () => {
      throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
    })
    retry()
    expect(add).toHaveBeenCalledOnce()
    await pending
    retry()
    await vi.waitFor(() => expect(live.setCodexAccounts).toHaveBeenCalledWith(result))
    expect(live.setCodexAction.mock.calls).toEqual([['adding'], ['idle'], ['adding'], ['idle']])
    dispose()
    expect(retired.setCodexAccounts).not.toHaveBeenCalled()
    expect(mocks.markRestart).toHaveBeenCalledWith(
      expect.objectContaining({ previousAccountId: 'b', nextAccountId: 'c' })
    )
  })

  it('passes the current Claude account to session handling after a remount', async () => {
    const retired = pane(null, 'a')
    const unmount = retired.mount()
    await retired.claude('adding', failedAdd(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE))
    unmount()
    const live = pane(null, 'b')
    const dispose = live.mount()
    mocks.toastError.mock.calls[0][1].action.onClick()
    await vi.waitFor(() => expect(mocks.handleClaudeSwitch).toHaveBeenCalledOnce())
    expect(mocks.handleClaudeSwitch.mock.calls[0]).toMatchObject([
      { before: { accountId: 'b' }, after: { accountId: 'c' } }
    ])
    dispose()
    expect(live.setClaudeAccounts).toHaveBeenCalledWith(result)
    expect(retired.setClaudeAccounts).not.toHaveBeenCalled()
  })

  it('recognizes closed sign-ins across IPC wrappers before localizing', async () => {
    const path = 'auto.components.settings.accountsPaneActionErrors'
    i18n.addResource('x-pseudo', 'translation', `${path}.codexSignInClosedEarly`, '[Codex]')
    i18n.addResource('x-pseudo', 'translation', `${path}.claudeSignInClosedEarly`, '[Claude]')
    try {
      await i18n.changeLanguage('x-pseudo')
      for (const [provider, message, matches, describeError] of [
        [
          'Codex',
          CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE,
          isCodexSignInClosedEarly,
          getCodexOnboardingSignInErrorDescription
        ],
        [
          'Claude',
          CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE,
          isClaudeSignInClosedEarly,
          getClaudeOnboardingSignInErrorDescription
        ]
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

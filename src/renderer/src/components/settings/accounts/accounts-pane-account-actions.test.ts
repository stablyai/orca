import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import {
  CODEX_LOGIN_CANCELLED_MESSAGE,
  CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE
} from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE } from '../../../../../shared/agent-accounts/claude/claude-sign-in-link'
import {
  createClaudeAccountActionRunner,
  createCodexAccountActionRunner
} from './accounts-pane-account-actions'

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

function pane(label: string | null) {
  const setCodexAction = vi.fn()
  const setCodexAccounts = vi.fn()
  const isCurrentAccountOwner = vi.fn(() => true)
  const run = createCodexAccountActionRunner({
    settings: getDefaultSettings('/tmp'),
    accountOwner:
      label === null ? { kind: 'local' } : { kind: 'environment', environmentId: 'paired' },
    accountRuntime: { runtime: 'host', label: label ?? 'This device' },
    isRemoteAccountScope: label !== null,
    codexAccounts: { accounts: [], activeAccountId: null },
    setCodexAccounts,
    setCodexAccountsLoaded: vi.fn(),
    setCodexAction,
    fetchSettings: vi.fn(),
    recordFeatureInteraction: vi.fn(),
    isCurrentAccountOwner
  })
  return { run, setCodexAction, setCodexAccounts, isCurrentAccountOwner }
}

describe('Codex account failure toasts', () => {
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

  it('shows a one-line closed-early toast with Try again and guards overlapping or stale retries', async () => {
    const codex = pane(null)
    let codexAttempts = 0
    await codex.run('adding', () =>
      ++codexAttempts === 1
        ? Promise.reject(new Error(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE))
        : Promise.resolve({ accounts: [], activeAccountId: null })
    )
    expect(mocks.toastError).toHaveBeenCalledWith(
      CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE,
      expect.objectContaining({
        action: expect.objectContaining({ label: 'Try again', onClick: expect.any(Function) })
      })
    )
    expect(mocks.toastError.mock.calls[0]?.[1]).not.toHaveProperty('description')
    expect(codex.setCodexAccounts).not.toHaveBeenCalled()

    // While another sign-in is in flight, clicking the old toast does not start or clobber it.
    const inflight = Promise.withResolvers<{ accounts: []; activeAccountId: null }>()
    const remounted = pane(null)
    const activeRun = remounted.run('adding', () => {
      codexAttempts += 1
      return inflight.promise
    })
    mocks.toastError.mock.calls[0]?.[1]?.action?.onClick()
    expect(codexAttempts).toBe(2)
    expect(remounted.setCodexAction.mock.calls.at(-1)).toEqual(['adding'])
    inflight.resolve({ accounts: [], activeAccountId: null })
    await activeRun

    // Once idle, clicking Try again restarts sign-in cleanly.
    mocks.toastError.mock.calls[0]?.[1]?.action?.onClick()
    await vi.waitFor(() => expect(codex.setCodexAccounts).toHaveBeenCalledOnce())
    expect(codexAttempts).toBe(3)

    // Claude retry after active account changes A -> B reads live roster B (not stale A).
    const mk = (id: string) => ({
      id,
      email: `${id}@e.test`,
      authMethod: 'subscription-oauth' as const,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    })
    const [a, b, c] = [mk('a'), mk('b'), mk('c')]
    const setClaudeAccounts = vi.fn()
    const setClaudeAction = vi.fn()
    const claudeRunner = (claudeAccounts: { accounts: (typeof a)[]; activeAccountId: string }) =>
      createClaudeAccountActionRunner({
        accountOwner: { kind: 'local' },
        accountRuntime: { runtime: 'host', label: 'This device' },
        isRemoteAccountScope: false,
        claudeAccounts,
        setClaudeAccounts,
        setClaudeAction,
        fetchSettings: vi.fn(),
        recordFeatureInteraction: vi.fn(),
        isCurrentAccountOwner: () => true
      })

    let claudeAttempts = 0
    await claudeRunner({ accounts: [a, b], activeAccountId: 'a' })('adding', () =>
      ++claudeAttempts === 1
        ? Promise.reject(new Error(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE))
        : Promise.resolve({ accounts: [a, b, c], activeAccountId: 'b' })
    )
    expect(mocks.toastError).toHaveBeenCalledWith(
      CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE,
      expect.objectContaining({
        action: expect.objectContaining({ label: 'Try again', onClick: expect.any(Function) })
      })
    )
    expect(mocks.toastError.mock.calls[1]?.[1]).not.toHaveProperty('description')

    claudeRunner({ accounts: [a, b], activeAccountId: 'b' })
    mocks.toastError.mock.calls[1]?.[1]?.action?.onClick()
    await vi.waitFor(() =>
      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith('Claude account updated.', {
        description: 'Account added. Select it to use it for the next Claude you start.'
      })
    )
    expect(claudeAttempts).toBe(2)
    expect(setClaudeAccounts).toHaveBeenCalledOnce()
    expect(mocks.handleClaudeSwitch).not.toHaveBeenCalled()
  })
})

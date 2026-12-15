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

const mocks = vi.hoisted(() => ({ toastError: vi.fn(), toastInfo: vi.fn(), markRestart: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError, info: mocks.toastInfo } }))
vi.mock('@/lib/agent-session/accounts/codex/codex-session-restart', () => ({
  markLiveCodexSessionsForRestart: mocks.markRestart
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

  it('shows a one-line closed-early toast with Try again for Codex and Claude and restarts sign-in on click', async () => {
    const codex = pane(null)
    let codexAttempts = 0
    await codex.run('adding', () => {
      codexAttempts += 1
      if (codexAttempts === 1) {
        return Promise.reject(new Error(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE))
      }
      return Promise.resolve({ accounts: [], activeAccountId: null })
    })
    expect(mocks.toastError).toHaveBeenCalledWith(
      CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE,
      expect.objectContaining({
        action: expect.objectContaining({ label: 'Try again', onClick: expect.any(Function) })
      })
    )
    expect(mocks.toastError.mock.calls[0]?.[1]).not.toHaveProperty('description')
    expect(codex.setCodexAccounts).not.toHaveBeenCalled()
    expect(codex.setCodexAction.mock.calls).toEqual([['adding'], ['idle']])

    mocks.toastError.mock.calls[0]?.[1]?.action?.onClick()
    await vi.waitFor(() => expect(codexAttempts).toBe(2))
    expect(codex.setCodexAccounts).toHaveBeenCalledOnce()

    const setClaudeAccounts = vi.fn()
    const setClaudeAction = vi.fn()
    const runClaude = createClaudeAccountActionRunner({
      accountOwner: { kind: 'local' },
      accountRuntime: { runtime: 'host', label: 'This device' },
      isRemoteAccountScope: false,
      claudeAccounts: { accounts: [], activeAccountId: null },
      setClaudeAccounts,
      setClaudeAction,
      fetchSettings: vi.fn(),
      recordFeatureInteraction: vi.fn(),
      isCurrentAccountOwner: () => true
    })
    let claudeAttempts = 0
    await runClaude('adding', () => {
      claudeAttempts += 1
      if (claudeAttempts === 1) {
        return Promise.reject(new Error(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE))
      }
      return Promise.resolve({ accounts: [], activeAccountId: null })
    })
    expect(mocks.toastError).toHaveBeenCalledWith(
      CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE,
      expect.objectContaining({
        action: expect.objectContaining({ label: 'Try again', onClick: expect.any(Function) })
      })
    )
    expect(mocks.toastError.mock.calls[1]?.[1]).not.toHaveProperty('description')
    expect(setClaudeAccounts).not.toHaveBeenCalled()
    expect(setClaudeAction.mock.calls).toEqual([['adding'], ['idle']])

    mocks.toastError.mock.calls[1]?.[1]?.action?.onClick()
    await vi.waitFor(() => expect(claudeAttempts).toBe(2))
    expect(setClaudeAccounts).toHaveBeenCalledOnce()
  })
})

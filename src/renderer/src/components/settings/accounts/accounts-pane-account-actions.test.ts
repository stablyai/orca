import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { CODEX_LOGIN_CANCELLED_MESSAGE } from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import { createCodexAccountActionRunner } from './accounts-pane-account-actions'

const mocks = vi.hoisted(() => ({ toastError: vi.fn(), markRestart: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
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
})

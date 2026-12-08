import { describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { updateProviderAccountsFromSnapshot } from '../accounts-pane-provider-snapshot'
import { getClaudeSystemDefaultSignInWarning } from './claude-account-auth-warning'

const HOST = { runtime: 'host' as const, wslDistro: null }
const HOST_RUNTIME = { runtime: 'host' as const }
const NO_ACTIVE_ACCOUNTS = { activeAccountId: null }

function claudeLimits(overrides: Partial<ProviderRateLimits> = {}): ProviderRateLimits {
  return {
    provider: 'claude',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'unavailable',
    ...overrides
  }
}

describe('getClaudeSystemDefaultSignInWarning', () => {
  it('flags a local system-default row when usage confirms missing credentials', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({
          usageMetadata: { failureKind: 'missing-credentials' }
        }),
        target: HOST,
        runtime: HOST_RUNTIME,
        accounts: NO_ACTIVE_ACCOUNTS
      })
    ).toBe('missing-sign-in')
  })

  it('flags a local system-default row when the usage error says the login is gone', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({
          status: 'error',
          error: 'Not logged in. Please run /login'
        }),
        target: HOST,
        runtime: HOST_RUNTIME,
        accounts: NO_ACTIVE_ACCOUNTS
      })
    ).toBe('missing-sign-in')
  })

  it('ignores a desktop snapshot when the caller has no limits for this host', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: null,
        target: HOST,
        runtime: HOST_RUNTIME,
        accounts: NO_ACTIVE_ACCOUNTS
      })
    ).toBeNull()
  })

  it('stays quiet when a saved Claude account is the active login', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({
          usageMetadata: { failureKind: 'missing-credentials' }
        }),
        target: HOST,
        runtime: HOST_RUNTIME,
        accounts: { activeAccountId: 'saved-claude' }
      })
    ).toBeNull()
  })

  it('stays quiet when the usage poll describes a different runtime', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({
          usageMetadata: { failureKind: 'missing-credentials' }
        }),
        target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
        runtime: HOST_RUNTIME,
        accounts: NO_ACTIVE_ACCOUNTS
      })
    ).toBeNull()
  })

  it('stays quiet when the poll already has usage windows', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({
          status: 'ok',
          session: {
            usedPercent: 10,
            windowMinutes: 300,
            resetsAt: null,
            resetDescription: null
          },
          usageMetadata: { failureKind: 'missing-credentials' }
        }),
        target: HOST,
        runtime: HOST_RUNTIME,
        accounts: NO_ACTIVE_ACCOUNTS
      })
    ).toBeNull()
  })

  it('does not treat a network failure as signed out', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({
          status: 'error',
          error: 'network down',
          usageMetadata: { failureKind: 'network' }
        }),
        target: HOST,
        runtime: HOST_RUNTIME,
        accounts: NO_ACTIVE_ACCOUNTS
      })
    ).toBeNull()
  })

  it('does not warn while the first usage poll is still fetching', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({
          status: 'fetching',
          usageMetadata: { failureKind: 'missing-credentials' }
        }),
        target: HOST,
        runtime: HOST_RUNTIME,
        accounts: NO_ACTIVE_ACCOUNTS
      })
    ).toBeNull()
  })

  it('matches an explicit WSL poll to the resolved default distro', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({
          usageMetadata: { failureKind: 'missing-credentials' }
        }),
        target: { runtime: 'wsl', wslDistro: 'Debian' },
        runtime: { runtime: 'wsl', wslDistro: null },
        defaultWslDistro: 'Debian',
        accounts: NO_ACTIVE_ACCOUNTS
      })
    ).toBe('missing-sign-in')
  })

  it('ignores a WSL poll for a distro other than the resolved default', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({
          usageMetadata: { failureKind: 'missing-credentials' }
        }),
        target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
        runtime: { runtime: 'wsl', wslDistro: null },
        defaultWslDistro: 'Debian',
        accounts: NO_ACTIVE_ACCOUNTS
      })
    ).toBeNull()
  })

  it('does not let an active account from another WSL distro suppress the default warning', () => {
    const accountSelection = {
      activeAccountId: null,
      activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'ubuntu-account' } }
    }
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({ usageMetadata: { failureKind: 'missing-credentials' } }),
        target: { runtime: 'wsl', wslDistro: 'Debian' },
        runtime: { runtime: 'wsl', wslDistro: null },
        defaultWslDistro: 'Debian',
        accounts: accountSelection
      })
    ).toBe('missing-sign-in')
  })

  it('uses the account selected for the resolved default WSL distro', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({ usageMetadata: { failureKind: 'missing-credentials' } }),
        target: { runtime: 'wsl', wslDistro: 'Debian' },
        runtime: { runtime: 'wsl', wslDistro: null },
        defaultWslDistro: 'Debian',
        accounts: {
          activeAccountId: null,
          activeAccountIdsByRuntime: {
            host: null,
            wsl: { Debian: 'debian-account', Ubuntu: 'ubuntu-account' }
          }
        }
      })
    ).toBeNull()
  })

  it('honors an explicit WSL default lane selection before distro-specific selections', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({ usageMetadata: { failureKind: 'missing-credentials' } }),
        target: { runtime: 'wsl', wslDistro: 'Debian' },
        runtime: { runtime: 'wsl', wslDistro: null },
        defaultWslDistro: 'Debian',
        accounts: {
          activeAccountId: null,
          activeAccountIdsByRuntime: {
            host: null,
            wsl: { __default__: 'default-account', Debian: 'debian-account' }
          }
        }
      })
    ).toBeNull()
  })

  it('falls back to the resolved default distro when the explicit WSL default lane is empty', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({ usageMetadata: { failureKind: 'missing-credentials' } }),
        target: { runtime: 'wsl', wslDistro: 'Debian' },
        runtime: { runtime: 'wsl', wslDistro: null },
        defaultWslDistro: 'Debian',
        accounts: {
          activeAccountId: null,
          activeAccountIdsByRuntime: {
            host: null,
            wsl: { __default__: null, Debian: 'debian-account' }
          }
        }
      })
    ).toBeNull()
  })

  it('matches an explicit runtime to the same explicit WSL poll', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({
          usageMetadata: { failureKind: 'missing-credentials' }
        }),
        target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
        runtime: { runtime: 'wsl', wslDistro: 'Ubuntu' },
        defaultWslDistro: 'Debian',
        accounts: NO_ACTIVE_ACCOUNTS
      })
    ).toBe('missing-sign-in')
  })

  it('stays quiet when the WSL default cannot be resolved', () => {
    expect(
      getClaudeSystemDefaultSignInWarning({
        limits: claudeLimits({
          usageMetadata: { failureKind: 'missing-credentials' }
        }),
        target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
        runtime: { runtime: 'wsl', wslDistro: null },
        accounts: NO_ACTIVE_ACCOUNTS
      })
    ).toBeNull()
  })
})

describe('updateProviderAccountsFromSnapshot', () => {
  it('updates only providers with successful snapshots', () => {
    const setClaudeAccounts = vi.fn()
    const setClaudeLoaded = vi.fn()
    const setCodexAccounts = vi.fn()
    const setCodexLoaded = vi.fn()
    const claudeSnapshot = { accounts: [], activeAccountId: null }
    const codexSnapshot = { accounts: [], activeAccountId: null }

    updateProviderAccountsFromSnapshot(
      { claude: claudeSnapshot, codex: codexSnapshot, failedProviders: ['claude'] },
      [setClaudeAccounts, setClaudeLoaded, setCodexAccounts, setCodexLoaded]
    )

    expect(setClaudeAccounts).not.toHaveBeenCalled()
    expect(setClaudeLoaded).not.toHaveBeenCalled()
    expect(setCodexAccounts).toHaveBeenCalledWith(codexSnapshot)
    expect(setCodexLoaded).toHaveBeenCalledWith(true)
  })

  it('updates Claude accounts after a successful snapshot', () => {
    const setClaudeAccounts = vi.fn()
    const setClaudeLoaded = vi.fn()
    const setCodexAccounts = vi.fn()
    const setCodexLoaded = vi.fn()
    const claudeSnapshot = { accounts: [], activeAccountId: null }
    const codexSnapshot = { accounts: [], activeAccountId: null }

    updateProviderAccountsFromSnapshot(
      { claude: claudeSnapshot, codex: codexSnapshot, failedProviders: ['codex'] },
      [setClaudeAccounts, setClaudeLoaded, setCodexAccounts, setCodexLoaded]
    )

    expect(setClaudeAccounts).toHaveBeenCalledWith(claudeSnapshot)
    expect(setClaudeLoaded).toHaveBeenCalledWith(true)
    expect(setCodexAccounts).not.toHaveBeenCalled()
    expect(setCodexLoaded).not.toHaveBeenCalled()
  })
})

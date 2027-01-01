import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../agent-usage/rate-limits/rate-limit-types'
import type {
  CodexManagedAccountSummary,
  CodexSystemDefaultIdentity
} from '../managed-account-types'
import {
  codexCliReadingIndicatesSignOut,
  findDuplicateSavedCodexAccount,
  resolveCodexCliLoginDuplicateDisplay
} from './codex-cli-login-duplicate'

function savedAccount(
  id: string,
  overrides: Partial<CodexManagedAccountSummary> = {}
): CodexManagedAccountSummary {
  return {
    id,
    email: `${id}@example.test`,
    managedHomeRuntime: 'host',
    wslDistro: null,
    providerAccountId: `acct-${id}`,
    workspaceLabel: null,
    workspaceAccountId: `acct-${id}`,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    ...overrides
  }
}

function oauthSystemDefault(
  overrides: Partial<CodexSystemDefaultIdentity> = {}
): CodexSystemDefaultIdentity {
  return {
    hasAuth: true,
    authKind: 'oauth',
    email: 'work@example.test',
    providerAccountId: 'acct-work',
    workspaceLabel: null,
    workspaceAccountId: 'acct-work',
    ...overrides
  }
}

describe('codex-cli-login-duplicate', () => {
  it('matches a confirmed duplicate by canonical providerAccountId and email and hides by default', () => {
    const accounts = [
      savedAccount('work', { email: 'Work@Example.Test', providerAccountId: 'acct-work' }),
      savedAccount('personal', {
        email: 'personal@example.test',
        providerAccountId: 'acct-personal'
      })
    ]
    const result = resolveCodexCliLoginDuplicateDisplay({
      runtime: 'host',
      systemDefault: oauthSystemDefault(),
      accounts,
      activeAccountId: 'personal',
      showDuplicate: false
    })

    expect(result.duplicateAccount?.id).toBe('work')
    expect(result.hideSystemDefaultRow).toBe(true)
    expect(result.mergedIntoSavedAccountId).toBe('work')
  })

  it('never matches two accounts sharing an email with distinct providerAccountIds', () => {
    const accounts = [
      savedAccount('team-a', {
        email: 'alex@example.test',
        providerAccountId: 'acct-team-a',
        workspaceAccountId: 'acct-team-a'
      }),
      savedAccount('team-b', {
        email: 'alex@example.test',
        providerAccountId: 'acct-team-b',
        workspaceAccountId: 'acct-team-b'
      })
    ]
    const systemDefault = oauthSystemDefault({
      email: 'alex@example.test',
      providerAccountId: 'acct-team-c',
      workspaceAccountId: 'acct-team-c'
    })

    const result = resolveCodexCliLoginDuplicateDisplay({
      runtime: 'host',
      systemDefault,
      accounts,
      activeAccountId: 'team-a',
      showDuplicate: false
    })

    expect(result).toEqual({
      duplicateAccount: null,
      hideSystemDefaultRow: false,
      mergedIntoSavedAccountId: null
    })
  })

  it('never matches when workspaceAccountIds conflict or an explicit workspace ID is unverified', () => {
    const accountWithWsA = savedAccount('ws-a', {
      email: 'alex@example.test',
      providerAccountId: 'acct-shared',
      workspaceAccountId: 'ws-a'
    })
    const accountLegacy = savedAccount('legacy', {
      email: 'alex@example.test',
      providerAccountId: 'acct-shared',
      workspaceAccountId: null
    })

    expect(
      findDuplicateSavedCodexAccount({
        runtime: 'host',
        systemDefault: oauthSystemDefault({
          email: 'alex@example.test',
          providerAccountId: 'acct-shared',
          workspaceAccountId: 'ws-b'
        }),
        accounts: [accountWithWsA]
      })
    ).toBeNull()

    expect(
      findDuplicateSavedCodexAccount({
        runtime: 'host',
        systemDefault: oauthSystemDefault({
          email: 'alex@example.test',
          providerAccountId: 'acct-shared',
          workspaceAccountId: 'ws-a'
        }),
        accounts: [accountLegacy]
      })
    ).toBeNull()

    expect(
      findDuplicateSavedCodexAccount({
        runtime: 'host',
        systemDefault: oauthSystemDefault({
          email: 'alex@example.test',
          providerAccountId: 'acct-shared',
          workspaceAccountId: undefined
        }),
        accounts: [accountWithWsA]
      })
    ).toBeNull()

    // Older hosts omit workspaceAccountId while non-workspace accounts store null or repeat providerAccountId.
    expect(
      findDuplicateSavedCodexAccount({
        runtime: 'host',
        systemDefault: oauthSystemDefault({
          email: 'alex@example.test',
          providerAccountId: 'acct-shared',
          workspaceAccountId: undefined
        }),
        accounts: [accountLegacy]
      })?.id
    ).toBe('legacy')
  })

  it('never matches missing, empty, signed-out, api-key, errored, or WSL identities', () => {
    const accounts = [
      savedAccount('work', { email: 'work@example.test', providerAccountId: 'acct-work' }),
      savedAccount('wsl-work', {
        email: 'work@example.test',
        providerAccountId: 'acct-work',
        managedHomeRuntime: 'wsl',
        wslDistro: 'Ubuntu'
      })
    ]

    expect(
      findDuplicateSavedCodexAccount({ runtime: 'host', systemDefault: undefined, accounts })
    ).toBeNull()
    expect(
      findDuplicateSavedCodexAccount({
        runtime: 'host',
        systemDefault: oauthSystemDefault({ hasAuth: false }),
        accounts
      })
    ).toBeNull()
    expect(
      findDuplicateSavedCodexAccount({
        runtime: 'host',
        systemDefault: oauthSystemDefault({ authKind: 'none' }),
        accounts
      })
    ).toBeNull()
    expect(
      findDuplicateSavedCodexAccount({
        runtime: 'host',
        systemDefault: oauthSystemDefault({ authKind: 'api-key' }),
        accounts
      })
    ).toBeNull()
    expect(
      findDuplicateSavedCodexAccount({
        runtime: 'host',
        systemDefault: oauthSystemDefault({ providerAccountId: '   ' }),
        accounts
      })
    ).toBeNull()
    expect(
      findDuplicateSavedCodexAccount({
        runtime: 'host',
        systemDefault: oauthSystemDefault({ email: '' }),
        accounts
      })
    ).toBeNull()
    expect(
      findDuplicateSavedCodexAccount({
        runtime: 'host',
        systemDefault: oauthSystemDefault(),
        accounts,
        systemDefaultNeedsSignIn: true
      })
    ).toBeNull()
    expect(
      findDuplicateSavedCodexAccount({
        runtime: 'wsl',
        systemDefault: oauthSystemDefault(),
        accounts
      })
    ).toBeNull()
    expect(
      findDuplicateSavedCodexAccount({
        runtime: 'host',
        systemDefault: oauthSystemDefault(),
        accounts: [accounts[1]]
      })
    ).toBeNull()
  })

  it('picks deterministically when multiple saved accounts match: active first, else display order', () => {
    const first = savedAccount('first', {
      email: 'work@example.test',
      providerAccountId: 'acct-work',
      workspaceAccountId: 'acct-work'
    })
    const second = savedAccount('second', {
      email: 'work@example.test',
      providerAccountId: 'acct-work',
      workspaceAccountId: 'acct-work'
    })

    expect(
      findDuplicateSavedCodexAccount({
        runtime: 'host',
        systemDefault: oauthSystemDefault(),
        accounts: [first, second],
        activeAccountId: 'second'
      })?.id
    ).toBe('second')

    expect(
      findDuplicateSavedCodexAccount({
        runtime: 'host',
        systemDefault: oauthSystemDefault(),
        accounts: [first, second],
        activeAccountId: null
      })?.id
    ).toBe('first')
  })

  it('supports reversible show/hide display preference and auto-shows when CLI login changes account', () => {
    const accounts = [
      savedAccount('work', { email: 'work@example.test', providerAccountId: 'acct-work' }),
      savedAccount('personal', {
        email: 'personal@example.test',
        providerAccountId: 'acct-personal'
      })
    ]

    // Hidden by default when confirmed duplicate.
    const hidden = resolveCodexCliLoginDuplicateDisplay({
      runtime: 'host',
      systemDefault: oauthSystemDefault(),
      accounts,
      activeAccountId: 'work',
      showDuplicate: false
    })
    expect(hidden.hideSystemDefaultRow).toBe(true)
    expect(hidden.mergedIntoSavedAccountId).toBe('work')

    // User clicks "Show in list" -> row reappears, match stays known so Settings can offer "Hide from list".
    const shown = resolveCodexCliLoginDuplicateDisplay({
      runtime: 'host',
      systemDefault: oauthSystemDefault(),
      accounts,
      activeAccountId: 'work',
      showDuplicate: true
    })
    expect(shown.duplicateAccount?.id).toBe('work')
    expect(shown.hideSystemDefaultRow).toBe(false)
    expect(shown.mergedIntoSavedAccountId).toBeNull()

    // User clicks "Hide from list" again -> hidden again.
    const hiddenAgain = resolveCodexCliLoginDuplicateDisplay({
      runtime: 'host',
      systemDefault: oauthSystemDefault(),
      accounts,
      activeAccountId: 'work',
      showDuplicate: false
    })
    expect(hiddenAgain.hideSystemDefaultRow).toBe(true)

    // CLI login switches to a third non-duplicate account -> automatically shown despite showDuplicate=false.
    const differentLogin = resolveCodexCliLoginDuplicateDisplay({
      runtime: 'host',
      systemDefault: oauthSystemDefault({
        email: 'third@example.test',
        providerAccountId: 'acct-third',
        workspaceAccountId: 'acct-third'
      }),
      accounts,
      activeAccountId: 'work',
      showDuplicate: false
    })
    expect(differentLogin).toEqual({
      duplicateAccount: null,
      hideSystemDefaultRow: false,
      mergedIntoSavedAccountId: null
    })

    // keepVisible forces row visible (e.g. remote Windows host where CLI login clears hidden WSL lanes).
    const keptVisible = resolveCodexCliLoginDuplicateDisplay({
      runtime: 'host',
      systemDefault: oauthSystemDefault(),
      accounts,
      activeAccountId: 'work',
      showDuplicate: false,
      keepVisible: true
    })
    expect(keptVisible.duplicateAccount?.id).toBe('work')
    expect(keptVisible.hideSystemDefaultRow).toBe(false)
    expect(keptVisible.mergedIntoSavedAccountId).toBeNull()
  })

  it('recognizes unavailable missing-credentials readings as signed out alongside confirmed error sign-outs', () => {
    const base: ProviderRateLimits = {
      provider: 'codex',
      session: null,
      weekly: null,
      updatedAt: 1_700_000_000_000,
      error: 'Not signed in',
      status: 'unavailable'
    }

    expect(
      codexCliReadingIndicatesSignOut({
        ...base,
        status: 'unavailable',
        usageMetadata: { failureKind: 'missing-credentials' }
      })
    ).toBe(true)

    expect(
      codexCliReadingIndicatesSignOut({
        ...base,
        status: 'error',
        error: 'token_revoked',
        usageMetadata: { failureKind: 'stale-token' }
      })
    ).toBe(false)

    expect(
      codexCliReadingIndicatesSignOut(
        {
          ...base,
          status: 'error',
          error: 'token_revoked',
          usageMetadata: { failureKind: 'stale-token' }
        },
        { includeStaleToken: true }
      )
    ).toBe(true)

    expect(
      codexCliReadingIndicatesSignOut({
        ...base,
        status: 'error',
        error: 'token_revoked'
      })
    ).toBe(true)

    expect(codexCliReadingIndicatesSignOut({ ...base, status: 'ok', error: null })).toBe(false)
    expect(codexCliReadingIndicatesSignOut(null)).toBe(false)
  })
})

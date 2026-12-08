import { describe, expect, it } from 'vitest'
import type { OwnerAccountsState } from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import type { ClaudeManagedAccountSummary } from '../../../../../shared/agent-accounts/managed-account-types'
import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { remoteClaudeAccountsKey } from './native-chat-claude-account-remote-key'

// The host reports a saved account's own folder whether or not it borrows System default's login.
const work: ClaudeManagedAccountSummary = {
  id: 'work',
  email: 'work@example.test',
  authMethod: 'subscription-oauth',
  organizationUuid: 'org-work',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1,
  home: '/data/claude-profiles/work/home'
}

function hostState(
  account: ClaudeManagedAccountSummary,
  systemDefault: { organizationUuid: string } = { organizationUuid: 'org-work' },
  rateLimits: RateLimitState | null = null
): OwnerAccountsState {
  return {
    failure: null,
    snapshot: {
      claude: {
        accounts: [account],
        activeAccountId: 'work',
        systemDefaultEmail: 'work@example.test',
        systemDefaultOrganizationUuid: systemDefault.organizationUuid,
        systemDefaultHome: '/home/fixture/.claude'
      },
      codex: { accounts: [], activeAccountId: null },
      rateLimits
    }
  }
}

function usage(usedPercent: number, updatedAt: number): RateLimitState {
  return createEmptyRateLimitState({
    claude: {
      provider: 'claude',
      session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt,
      error: null,
      status: 'ok'
    }
  })
}

describe('remoteClaudeAccountsKey', () => {
  it('changes when an account stops borrowing System default, with all else the same', () => {
    // Its id, email, name, folder, timestamp and the selection stay; only the launch folder moves.
    const borrowing = { ...work, runsOnSystemDefault: true as const }
    expect(remoteClaudeAccountsKey(hostState(work))).not.toBe(
      remoteClaudeAccountsKey(hostState(borrowing))
    )
  })

  it("changes when System default's login moves to another organization under the same email", () => {
    expect(remoteClaudeAccountsKey(hostState(work, { organizationUuid: 'org-other' }))).not.toBe(
      remoteClaudeAccountsKey(hostState(work))
    )
  })

  it('stays the same when only usage changes', () => {
    expect(remoteClaudeAccountsKey(hostState(work, undefined, usage(80, 2)))).toBe(
      remoteClaudeAccountsKey(hostState(work, undefined, usage(10, 1)))
    )
  })
})

import { describe, expect, it } from 'vitest'
import type { OwnerAccountsState } from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type { ClaudeManagedAccountSummary } from '../../../../../shared/agent-accounts/managed-account-types'
import { remoteClaudeAccountsKey } from './native-chat-claude-account-remote-key'

const work: ClaudeManagedAccountSummary = {
  id: 'work',
  email: 'work@example.test',
  authMethod: 'subscription-oauth',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1,
  home: '/home/fixture/.claude',
  runsOnSystemDefault: true
}

function hostState(
  account: ClaudeManagedAccountSummary,
  rateLimits: ProviderAccountsSnapshot['rateLimits'] = null
): OwnerAccountsState {
  return {
    failure: null,
    snapshot: {
      claude: {
        accounts: [account],
        activeAccountId: 'work',
        systemDefaultEmail: 'work@example.test',
        systemDefaultHome: '/home/fixture/.claude'
      },
      codex: { accounts: [], activeAccountId: null },
      rateLimits
    }
  }
}

describe('remoteClaudeAccountsKey', () => {
  it('changes when an account signs in to its own folder and stops borrowing System default', () => {
    // Same id, email, name and selection: only the folder the account launches from moves.
    const ownFolder: ClaudeManagedAccountSummary = {
      ...work,
      updatedAt: 2,
      home: '/data/claude-profiles/work/home',
      runsOnSystemDefault: undefined
    }
    expect(remoteClaudeAccountsKey(hostState(ownFolder))).not.toBe(
      remoteClaudeAccountsKey(hostState(work))
    )
  })

  it('stays the same when only usage changes', () => {
    const usage = { claude: null, codex: null } as never
    expect(remoteClaudeAccountsKey(hostState(work, usage))).toBe(
      remoteClaudeAccountsKey(hostState(work))
    )
  })
})

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import {
  installClaudeProfileRouter,
  installClaudeProjectAccounts
} from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { CLAUDE_PINNED_ACCOUNT_MISSING_MESSAGE } from '../../../claude-accounts/profiles/routing/claude-profile-launch-errors'
import { claudeRoutedHomeAsync } from '../../../claude-accounts/profiles/routing/claude-profile-routed-home'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeChatAccount, claudeChatAccountPin } from './claude-chat-account-pin'

const roots: string[] = []
afterEach(() => {
  installClaudeProfileRouter(undefined)
  installClaudeProjectAccounts(undefined)
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function account(id: string): ClaudeManagedAccount {
  return {
    id,
    email: `${id}@example.com`,
    managedAuthPath: '',
    authMethod: 'subscription-oauth',
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
}

function router(saved: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'orca-claude-chat-account-'))
  roots.push(root)
  const made = new ClaudeProfileRouter({
    dataRoot: join(root, 'data'),
    userHome: join(root, 'home'),
    env: {},
    getSettings: () => ({
      claudeManagedAccounts: saved.map(account),
      activeClaudeManagedAccountId: 'personal',
      activeClaudeManagedAccountIdsByRuntime: { host: 'personal', wsl: {} },
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    })
  })
  for (const id of saved) {
    mkdirSync(made.accountHome(id), { recursive: true })
  }
  installClaudeProfileRouter(made)
  installClaudeProjectAccounts(() => ({ 'repo-business': 'business' }))
  return made
}

const chat = (workspaceId: string, started: boolean, claudeAccount?: string) => ({
  provider: 'claude',
  location: {
    executionHostId: 'local' as const,
    wslDistro: null,
    workspaceId,
    workspaceKind: 'git-worktree' as const
  },
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the chain's length is read here.
  providerHandleChain: started ? [{} as never] : [],
  ...(claudeAccount ? { claudeAccount } : {})
})

describe('a chat bound to a Claude account', () => {
  it('runs under its own account, not the selected one', async () => {
    const made = router(['personal', 'business'])
    const pin = claudeChatAccountPin(chat('repo-business::/work/tree', false))

    expect(await claudeRoutedHomeAsync(made, 'checked', pin)).toBe(made.accountHome('business'))
    expect((await made.prepareLaunch(pin)).envPatch).toEqual({
      CLAUDE_CONFIG_DIR: made.accountHome('business'),
      ORCA_CLAUDE_INJECTED_CONFIG_DIR: made.accountHome('business')
    })
    expect(await claudeRoutedHomeAsync(made, 'checked')).toBe(made.accountHome('personal'))
  })

  it('keeps the account it started on when its project default changes or is absent', () => {
    router(['personal', 'business'])

    expect(claudeChatAccount(chat('repo-business::/work/tree', true, 'personal'))).toBe('personal')
    expect(claudeChatAccount(chat('repo-business::/work/tree', true))).toBeUndefined()
    expect(claudeChatAccount(chat('repo-other::/work/tree', false))).toBeUndefined()
  })

  it('refuses a removed account rather than run under the selected one', async () => {
    const made = router(['personal'])
    const pin = claudeChatAccountPin(chat('repo-business::/work/tree', false))

    await expect(claudeRoutedHomeAsync(made, 'identity', pin)).rejects.toThrow(
      CLAUDE_PINNED_ACCOUNT_MISSING_MESSAGE
    )
    await expect(made.prepareLaunch(pin)).rejects.toThrow(CLAUDE_PINNED_ACCOUNT_MISSING_MESSAGE)
  })
})

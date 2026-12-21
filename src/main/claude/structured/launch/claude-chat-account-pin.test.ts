import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import {
  installClaudeChatAccountSettings,
  installClaudeProfileRouter
} from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { CLAUDE_PINNED_ACCOUNT_MISSING_MESSAGE } from '../../../claude-accounts/profiles/routing/claude-profile-launch-errors'
import { claudeRoutedHomeAsync } from '../../../claude-accounts/profiles/routing/claude-profile-routed-home'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeChatAccount, claudeChatAccountPin } from './claude-chat-account-pin'

const sourceRecord = vi.fn()
vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({ deps: { store: { getRecord: sourceRecord } } })
}))

const roots: string[] = []
afterEach(() => {
  installClaudeProfileRouter(undefined)
  installClaudeChatAccountSettings(undefined)
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function account(id: string, email = `${id}@example.com`): ClaudeManagedAccount {
  return {
    id,
    email,
    managedAuthPath: '',
    authMethod: 'subscription-oauth',
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
}

function router(saved: ClaudeManagedAccount[]) {
  const root = mkdtempSync(join(tmpdir(), 'orca-claude-chat-account-'))
  roots.push(root)
  const settings = {
    claudeManagedAccounts: saved,
    claudeAccountByProject: { 'repo-business': 'business' },
    activeClaudeManagedAccountId: 'personal',
    activeClaudeManagedAccountIdsByRuntime: { host: 'personal', wsl: {} },
    agentStatusHooksEnabled: false,
    disabledTuiAgents: []
  }
  const made = new ClaudeProfileRouter({
    dataRoot: join(root, 'data'),
    userHome: join(root, 'home'),
    env: {},
    getSettings: () => settings
  })
  for (const { id } of saved) {
    mkdirSync(made.accountHome(id), { recursive: true })
  }
  installClaudeProfileRouter(made)
  installClaudeChatAccountSettings(() => settings)
  return made
}

type Chat = Parameters<typeof claudeChatAccount>[0]
const chat = (workspaceId: string, own: Partial<Chat> = {}): Chat => ({
  provider: 'claude',
  location: {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId,
    workspaceKind: 'git-worktree'
  },
  providerHandleChain: [],
  ...own
})
const BUSINESS = 'repo-business::/work/tree'
const boundary = { operationId: 'clear', afterFence: 1, clearedAt: 1 }

describe('a chat bound to a Claude account', () => {
  it('runs under its own account, not the selected one', async () => {
    const made = router([account('personal'), account('business')])
    const pin = claudeChatAccountPin(chat(BUSINESS))

    expect(await claudeRoutedHomeAsync(made, 'checked', pin)).toBe(made.accountHome('business'))
    expect(made.launchEnv(pin)).toEqual({
      CLAUDE_CONFIG_DIR: made.accountHome('business'),
      ORCA_CLAUDE_INJECTED_CONFIG_DIR: made.accountHome('business')
    })
    expect(await claudeRoutedHomeAsync(made, 'checked')).toBe(made.accountHome('personal'))
  })

  it('keeps the account it started on when its project default changes', () => {
    router([account('personal'), account('business')])

    expect(claudeChatAccount(chat(BUSINESS, { claudeAccount: 'personal' }))).toBe('personal')
    expect(claudeChatAccount(chat('repo-other::/work/tree'))).toBeUndefined()
  })

  it('leaves a chat that already follows the selection doing so, even once cleared', () => {
    router([account('personal'), account('business')])

    expect(claudeChatAccount(chat(BUSINESS, { providerContextBoundary: boundary }))).toBeUndefined()
  })

  it("forks onto its source chat's account, not the project default or the selection", () => {
    router([account('personal'), account('business')])
    const forkedFrom = {
      sessionId: 'source',
      itemId: 'item',
      childBoundary: { kind: 'start' as const }
    }
    sourceRecord.mockReturnValue(chat(BUSINESS, { claudeAccount: 'personal' }))
    expect(claudeChatAccount(chat(BUSINESS, { forkedFrom }))).toBe('personal')

    sourceRecord.mockReturnValue(chat(BUSINESS))
    expect(claudeChatAccount(chat(BUSINESS, { forkedFrom }))).toBeUndefined()
  })

  it('refuses a removed account rather than run under the selected one', async () => {
    const made = router([account('personal')])
    const pin = claudeChatAccountPin(chat(BUSINESS))

    await expect(claudeRoutedHomeAsync(made, 'identity', pin)).rejects.toThrow(
      CLAUDE_PINNED_ACCOUNT_MISSING_MESSAGE
    )
    expect(() => made.launchEnv(pin)).toThrow(CLAUDE_PINNED_ACCOUNT_MISSING_MESSAGE)
  })

  it('finds its account again when the same login is saved under a new id, and no other', () => {
    const own = { claudeAccount: 'business', claudeAccountLogin: ':boss@acme.example' }
    router([account('personal'), account('business-2', 'boss@acme.example')])
    expect(claudeChatAccount(chat(BUSINESS, own))).toBe('business-2')

    router([account('personal'), account('business-2', 'other@acme.example')])
    expect(claudeChatAccount(chat(BUSINESS, own))).toBe('business')
  })
})

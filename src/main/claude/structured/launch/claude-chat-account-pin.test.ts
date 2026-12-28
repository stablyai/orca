import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import {
  installClaudeChatAccountSettings,
  installClaudeProfileRouter
} from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { CLAUDE_PINNED_ACCOUNT_MISSING_MESSAGE } from '../../../claude-accounts/profiles/routing/claude-profile-launch-errors'
import { claudeRoutedHomeAsync } from '../../../claude-accounts/profiles/routing/claude-profile-routed-home'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { pinAgentSessionRecordClaudeAccount } from '../../../runtime/agent-session/records/agent-session-record-launch-directory-pin'
import { claudeChatAccount, claudeChatAccountPin } from './claude-chat-account-pin'
import { resolveClaudeLaunchPartFixture } from './claude-structured-launch-part.test-fixture'

const updateRecord = vi.fn()
const getRecord = vi.fn()
vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    deps: { store: { updateRecord, getRecord } }
  })
}))

const roots: string[] = []
afterEach(() => {
  updateRecord.mockReset()
  getRecord.mockReset()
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
    getSettings: () => settings,
    runSetup: async () => ({ outcome: 'prepared', surfaces: {}, warnings: [] })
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

  it("runs a fork that has not started under its source chat's account, through other forks", async () => {
    router([account('personal'), account('business-2', 'boss@acme.example')])
    const forkOf = (sessionId: string) => ({
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'fork' })),
      ...chat(BUSINESS),
      forkedFrom: { sessionId, itemId: 'item', childBoundary: { kind: 'start' as const } }
    })
    const source = { ...forkOf('fork'), forkedFrom: undefined }
    const bound = { ...source, claudeAccount: 'business', claudeAccountLogin: ':boss@acme.example' }
    const records: Record<string, unknown> = { middle: forkOf('source'), source: bound }
    getRecord.mockImplementation((id: string) => records[id] ?? null)

    // The source's account was removed and its login saved again: the fork recovers with it.
    expect(claudeChatAccount(forkOf('middle'))).toBe('business-2')
    const part = await resolveClaudeLaunchPartFixture(forkOf('middle'), {
      cwd: roots[0],
      providerHandle: null
    })
    await part.beforeSpawn?.()
    expect(updateRecord).toHaveBeenCalledWith(
      'fork',
      expect.objectContaining({ claudeAccount: 'business-2' })
    )
    // A source that follows the selection: so does its fork, not the project default.
    records.source = source
    expect(claudeChatAccount(forkOf('middle'))).toBeUndefined()
    records.middle = forkOf('middle')
    expect(claudeChatAccount(forkOf('middle'))).toBeUndefined()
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

  it('never matches a login stored without its organization to an account that has one', () => {
    const again = { ...account('business-2', 'boss@acme.example'), organizationUuid: 'org-a' }
    router([account('personal'), again])

    const early = { claudeAccount: 'business', claudeAccountLogin: ':boss@acme.example' }
    expect(claudeChatAccount(chat(BUSINESS, early))).toBe('business')
    const other = { claudeAccount: 'business', claudeAccountLogin: 'org-b:boss@acme.example' }
    expect(claudeChatAccount(chat(BUSINESS, other))).toBe('business')
  })

  it('follows a stored login to its organization or its new account id, and nothing else', () => {
    const record = {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'bound' })),
      claudeAccount: 'business',
      claudeAccountLogin: ':boss@acme.example'
    }
    const pinned = (claudeAccount: string, claudeAccountLogin: string) =>
      pinAgentSessionRecordClaudeAccount(record, { claudeAccount, claudeAccountLogin }, 2)

    expect(pinned('business', 'org-a:boss@acme.example').claudeAccountLogin).toBe(
      'org-a:boss@acme.example'
    )
    expect(pinned('business', 'org-a:other@acme.example')).toBe(record)
    expect(pinned('business-2', 'org-a:boss@acme.example')).toBe(record)
    // Saved again under a new id: kept, so that account's organization can complete it later.
    const moved = pinned('business-2', ':boss@acme.example')
    expect(moved.claudeAccount).toBe('business-2')
    expect(
      pinAgentSessionRecordClaudeAccount(
        moved,
        { claudeAccount: 'business-2', claudeAccountLogin: 'org-a:boss@acme.example' },
        3
      ).claudeAccountLogin
    ).toBe('org-a:boss@acme.example')
  })

  it('saves the account only in the step run before the spawn, never while preparing', async () => {
    router([account('personal'), account('business')])
    const record = {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'new-chat' })),
      ...chat(BUSINESS)
    }
    const launch = { cwd: roots[0], providerHandle: null }
    const failed = { ...launch, instructions: () => Promise.reject(new Error('no instructions')) }

    await expect(resolveClaudeLaunchPartFixture(record, failed)).rejects.toThrow('no instructions')
    const part = await resolveClaudeLaunchPartFixture(record, launch)
    expect(updateRecord).not.toHaveBeenCalled()

    await part.beforeSpawn?.()
    expect(updateRecord).toHaveBeenCalledWith(
      'new-chat',
      expect.objectContaining({ kind: 'claude-account', claudeAccount: 'business' })
    )
  })
})

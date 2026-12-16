import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { PluginHookChainOutcome } from '../../shared/plugins/workers/plugin-hook-chain'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { setPluginHookRunner } from '../plugins/hooks/plugin-hook-dispatch'
import { noteAutomationOfSession } from './bot-run-session-automation'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import { claudeRequestedAccountResolver } from './bot-claude-requested-account'

const accounts = [
  { id: 'a1', email: 'work@example.com' },
  { id: 'a2', email: 'home@example.com' }
].map((account) => ({
  ...account,
  managedAuthPath: `/tmp/${account.id}`,
  authMethod: 'subscription-oauth' as const,
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
}))

function payloadFields(payload: unknown): Record<string, unknown> {
  return typeof payload === 'object' && payload !== null
    ? Object.fromEntries(Object.entries(payload))
    : {}
}

const pinnedBot = (account: string): Bot =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the account path reads only id, account and accountFallback
  ({ id: 'bot-1', account }) as unknown as Bot

function wiring(
  automations: { id: string; account?: string; accountFallback?: 'host' }[],
  extra: {
    bots?: Bot[]
    selected?: string
    workerStarterBotId?: (record: AgentSessionRecord) => string | null
    accounts?: typeof accounts
  } = {}
) {
  const store = () => ({
    getBots: () => extra.bots ?? [],
    getSettings: () => ({
      claudeManagedAccounts: extra.accounts ?? accounts,
      activeClaudeManagedAccountId: extra.selected ?? null
    }),
    getWorktreeMeta: (id: string) =>
      id === 'ws-auto' ? { automationProvenance: { automationId: 'auto-1' } } : undefined,
    listAutomations: () => automations
  })
  const lookup = createBotLookupIndex(() => store().getBots())
  return {
    resolveClaudeRequestedAccount: claudeRequestedAccountResolver({
      store,
      botOfRecord: (record) => lookup.byHome(record.location.workspaceId),
      botById: (botId) => lookup.byId(botId),
      workerStarterBotId: extra.workerStarterBotId
    })
  }
}

const recordIn = (workspaceId: string): AgentSessionRecord =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only provider and location.workspaceId
  ({ provider: 'claude', location: { workspaceId } }) as unknown as AgentSessionRecord

describe('resolveClaudeRequestedAccount for an automation run in a bot home', () => {
  const homeRecord = (sessionId: string): AgentSessionRecord =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only provider, sessionId and location.workspaceId
    ({
      provider: 'claude',
      sessionId,
      location: { workspaceId: 'folder:home-1' }
    }) as unknown as AgentSessionRecord
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only id, account, accountFallback and the home folder
  const homeBot = {
    id: 'bot-1',
    account: 'work@example.com',
    folderWorkspaceId: 'home-1'
  } as unknown as Bot

  it('applies the automation account before the bot account', async () => {
    noteAutomationOfSession('run-session-1', 'auto-1')
    const run = wiring([{ id: 'auto-1', account: 'home@example.com' }], { bots: [homeBot] })
    expect(await run.resolveClaudeRequestedAccount(homeRecord('run-session-1'))).toEqual({
      kind: 'managed',
      accountId: 'a2',
      source: 'automation'
    })
  })

  it('honours the automation accountFallback, and keeps the bot account for another chat', async () => {
    noteAutomationOfSession('run-session-2', 'auto-1')
    const run = wiring(
      [{ id: 'auto-1', account: 'removed@example.com', accountFallback: 'host' }],
      {
        bots: [homeBot]
      }
    )
    expect(await run.resolveClaudeRequestedAccount(homeRecord('run-session-2'))).toBeNull()
    expect(await run.resolveClaudeRequestedAccount(homeRecord('plain-chat'))).toMatchObject({
      accountId: 'a1',
      source: 'bot'
    })
  })
})

describe('resolveClaudeRequestedAccount for a chat with no bot', () => {
  afterEach(() => setPluginHookRunner(null))

  it('uses the account of the automation that created the workspace', async () => {
    const { resolveClaudeRequestedAccount } = wiring([
      { id: 'auto-1', account: 'home@example.com' }
    ])
    expect(await resolveClaudeRequestedAccount(recordIn('ws-auto'))).toEqual({
      kind: 'managed',
      accountId: 'a2',
      source: 'automation'
    })
  })

  it('refuses when the automation names an account that is gone, unless it opted into the host', async () => {
    const refused = wiring([{ id: 'auto-1', account: 'removed@example.com' }])
    await expect(refused.resolveClaudeRequestedAccount(recordIn('ws-auto'))).rejects.toThrow(
      /automation account "removed@example.com"/
    )
    const optedIn = wiring([
      { id: 'auto-1', account: 'removed@example.com', accountFallback: 'host' }
    ])
    expect(await optedIn.resolveClaudeRequestedAccount(recordIn('ws-auto'))).toBeNull()
  })

  it('follows the host selection when the automation has no account and no plugin answers', async () => {
    const { resolveClaudeRequestedAccount } = wiring([{ id: 'auto-1' }])
    expect(await resolveClaudeRequestedAccount(recordIn('ws-auto'))).toBeNull()
  })

  it('lets a plugin pick the account and hands it the automation id', async () => {
    const seen: Record<string, unknown>[] = []
    setPluginHookRunner({
      wants: (event) => event === 'agent.account.resolve',
      run: async (_event, payload): Promise<PluginHookChainOutcome> => {
        const fields = payloadFields(payload)
        seen.push(fields)
        return { kind: 'continue', payload: { ...fields, account: 'work@example.com' } }
      }
    })
    const { resolveClaudeRequestedAccount } = wiring([{ id: 'auto-1' }])
    expect(await resolveClaudeRequestedAccount(recordIn('ws-auto'))).toEqual({
      kind: 'managed',
      accountId: 'a1',
      source: 'plugin'
    })
    expect(seen[0]).toMatchObject({ automationId: 'auto-1', workspaceId: 'ws-auto' })
  })

  it('asks the plugin about a plain workspace chat, with its project', async () => {
    const seen: Record<string, unknown>[] = []
    setPluginHookRunner({
      wants: (event) => event === 'agent.account.resolve',
      run: async (_event, payload): Promise<PluginHookChainOutcome> => {
        const fields = payloadFields(payload)
        seen.push(fields)
        return { kind: 'continue', payload: { ...fields, account: 'home@example.com' } }
      }
    })
    const { resolveClaudeRequestedAccount } = wiring([])
    expect(await resolveClaudeRequestedAccount(recordIn('repo-1::/work/tree'))).toEqual({
      kind: 'managed',
      accountId: 'a2',
      source: 'plugin'
    })
    expect(seen[0]).toMatchObject({ workspaceId: 'repo-1::/work/tree', repoId: 'repo-1' })
    expect(seen[0]).not.toHaveProperty('botId')
  })

  it('leaves a plain chat on the host selection when no plugin answers', async () => {
    const { resolveClaudeRequestedAccount } = wiring([
      { id: 'auto-1', account: 'home@example.com' }
    ])
    expect(await resolveClaudeRequestedAccount(recordIn('ws-plain'))).toBeNull()
  })

  it("keeps a worker on its pinned starter's account when the host selection moves", async () => {
    const worker = wiring([], {
      bots: [pinnedBot('work@example.com')],
      selected: 'a2',
      workerStarterBotId: () => 'bot-1'
    })
    expect(await worker.resolveClaudeRequestedAccount(recordIn('ws-worker'))).toEqual({
      kind: 'managed',
      accountId: 'a1',
      source: 'bot'
    })
  })

  it("refuses a worker whose pinned starter's account was removed, rather than using the host", async () => {
    const worker = wiring([], {
      bots: [pinnedBot('work@example.com')],
      selected: 'a2',
      accounts: accounts.filter((account) => account.id === 'a2'),
      workerStarterBotId: () => 'bot-1'
    })
    await expect(worker.resolveClaudeRequestedAccount(recordIn('ws-worker'))).rejects.toThrow(
      /bot account "work@example.com"/
    )
  })

  it('follows the host for a worker that no pinned bot started', async () => {
    const worker = wiring([], {
      bots: [pinnedBot('work@example.com')],
      selected: 'a2',
      workerStarterBotId: () => null
    })
    expect(await worker.resolveClaudeRequestedAccount(recordIn('ws-worker'))).toBeNull()
  })
})

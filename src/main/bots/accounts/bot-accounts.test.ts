import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { BotAccountsSchema, type BotAccounts } from '#shared/bots/settings/bot-accounts'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { SavedAccountProviders } from '../../saved-accounts/saved-account-providers'
import { chosenAccountInputRefusal } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-chosen-account'
import { handOverStructuredAgentSessionCommand } from '../../native-chat/agent-session-wire/operations/structured-agent-session-command-turn'
import { performThreadGoalChange } from '../../native-chat/agent-session-wire/operations/structured-agent-session-thread-goal'
import { createHostSidecarPromptSuggestions } from '../../native-chat/prompt-suggestions/structured-prompt-suggestion-host-factory'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { chatNamingAgentTarget } from '../../runtime/agent-session/naming/structured-chat-naming-agent-launch'
import { structuredChatNamingDeps } from '../../runtime/agent-session/naming/structured-chat-naming-runtime'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../../runtime/rpc/callers/rpc-caller-identity'
import { BOT_LOOK_AROUND_METHODS } from '../../runtime/rpc/methods/bots/work/look-around'
import { BOT_TEAM_SHARES_METHODS } from '../../runtime/rpc/methods/bots/sharing/team-shares'
import { generateConversationNameFromContext } from '../../text-generation/commit-message-text-generation'
import { changedBotAccounts, namedBotAccounts } from './bot-account-choices'
import { BotSessionAccounts, type BotSessionAccountSources } from './bot-session-accounts'

vi.mock('../../text-generation/commit-message-text-generation', async (original) => ({
  ...(await original<object>()),
  generateConversationNameFromContext: vi.fn()
}))
vi.mock('../team-share/team-sharing-switch', () => ({ teamSharingOn: () => true }))

const home = (id: string): AgentSessionAccountHome => ({
  variable: 'ACME_HOME',
  path: `/acme/${id}`
})

/** A provider no Orca code knows, as one added later is: only its registry entry exists. */
function acme(signedOut: ReadonlySet<string>): SavedAccountProviders {
  return {
    acme: {
      label: 'Acme',
      agents: ['acme-cli'],
      sessions: {
        moves: 'next-start',
        accounts: () =>
          ['one', 'two'].map((id) => ({
            id,
            label: `${id}@example.com`,
            names: [`${id}@example.com`],
            ...(signedOut.has(id) ? { unavailable: 'signed-out' as const } : {})
          })),
        home: async (id) => home(id)
      }
    }
  }
}

// Guards against starting a bot, or a worker below it, on another account than its owner chose.
it('runs a bot and its workers on a later provider’s account from its registry entry alone', async () => {
  const signedOut = new Set<string>()
  const providers = acme(signedOut)
  const host = { settings: () => ({}), launchEnv: () => ({}) }
  const saved = changedBotAccounts(
    undefined,
    { provider: 'acme', account: 'TWO@example.com' },
    host,
    providers
  )
  expect(saved).toEqual({ acme: 'two' })
  expect(namedBotAccounts(saved, host, providers)).toEqual([
    { provider: 'acme', account: 'two@example.com' }
  ])

  const accounts = BotAccountsSchema.parse(JSON.parse(JSON.stringify(saved)))
  const dispatch = (id: string, creator: string) => ({
    id,
    creator_orca_session_id: creator,
    creator_pane_key: null,
    creator_dispatch_id: null
  })
  const workers = new Map([
    ['worker', dispatch('d1', 'home-chat')],
    ['workers-worker', dispatch('d2', 'worker')],
    ['orphan', dispatch('d3', 'deleted-chat')],
    ['worker-in-other-home', dispatch('d4', 'home-chat')],
    ['persons-worker', dispatch('d5', 'own-chat')]
  ])
  const workspaces = new Map([
    ['home-chat', 'folder:bot-home'],
    ['worker', 'repo::/w1'],
    ['workers-worker', 'repo::/w2'],
    ['orphan', 'repo::/w3'],
    ['own-chat', 'repo::/w1'],
    ['worker-in-other-home', 'folder:other-home'],
    ['persons-worker', 'folder:bot-home'],
    ['others-chat', 'folder:other-home']
  ])
  const sources: BotSessionAccountSources = {
    bots: () => [
      { id: 'bot', name: 'Bot', folderWorkspaceId: 'bot-home', accounts },
      { id: 'other', name: 'Other', folderWorkspaceId: 'other-home' }
    ],
    accounts: host,
    providers,
    groupSeatBotId: () => undefined,
    chatRoot: (id) => id,
    workspaceOfSession: (id) => workspaces.get(id),
    dispatchOfWorker: (id) => workers.get(id),
    dispatchById: () => undefined
  }
  const accountOf = async (sessionId: string, provider = 'acme-cli', from = sources) => {
    const location = { workspaceId: workspaces.get(sessionId)!, wslDistro: null }
    const chosen = await new BotSessionAccounts(from).resolve({ sessionId, provider, location })
    return chosen && { accountId: chosen.accountId, home: chosen.home }
  }
  const two = { accountId: 'two', home: { variable: 'ACME_HOME', path: '/acme/two' } }
  await expect(accountOf('home-chat')).resolves.toEqual(two)
  await expect(accountOf('worker')).resolves.toEqual(two)
  await expect(accountOf('workers-worker')).resolves.toEqual(two)
  await expect(accountOf('own-chat')).resolves.toBeNull()
  // In another bot's home, a worker keeps its starter's account and everything else that bot's.
  await expect(accountOf('worker-in-other-home')).resolves.toEqual(two)
  await expect(accountOf('others-chat')).resolves.toBeNull()
  await expect(accountOf('persons-worker')).resolves.toEqual(two)
  await expect(accountOf('home-chat', 'codex')).resolves.toBeNull()
  await expect(accountOf('orphan')).rejects.toThrow("can't tell which bot started this chat")

  // Work handed to an open chat stays on the account too.
  const handTo = (sessionId: string) => () =>
    new BotSessionAccounts(sources).assertTakesWork(
      {
        sessionId,
        provider: 'acme-cli',
        location: { workspaceId: workspaces.get(sessionId)!, wslDistro: null }
      },
      { sessionId: 'home-chat' }
    )
  expect(handTo('worker')).not.toThrow()
  expect(handTo('own-chat')).toThrow("isn't set to use")

  signedOut.add('two')
  await expect(accountOf('workers-worker')).rejects.toThrow('two@example.com, is signed out')

  // An Orca without the provider keeps the choice and never starts its agent on another account.
  await expect(
    accountOf('home-chat', 'acme-cli', { ...sources, providers: undefined })
  ).rejects.toThrow('Update Orca on this computer')
})

it('keeps the other providers refusing when one of an unreadable choice is set again', () => {
  const providers = { ...acme(new Set()), other: { ...acme(new Set()).acme!, agents: ['other'] } }
  const host = { settings: () => ({}), launchEnv: () => ({}) }
  const unreadable = BotAccountsSchema.parse('damaged')
  const change = (account: string | null) =>
    changedBotAccounts(unreadable, { provider: 'acme', account }, host, providers)
  expect(change('one')).toEqual({ acme: 'one', other: null, unrecognized: 'acme,other' })
  expect(change(null)).toEqual({ other: null, unrecognized: 'acme,other' })

  // The lost value may have named an account for an agent only a newer Orca ties to a provider.
  const pins = (accounts: BotAccounts | undefined, provider: string, known = providers) =>
    new BotSessionAccounts({
      bots: () => [{ id: 'bot', name: 'Bot', folderWorkspaceId: 'bot-home', accounts }],
      accounts: host,
      providers: known,
      groupSeatBotId: () => undefined,
      chatRoot: (id) => id,
      workspaceOfSession: () => 'folder:bot-home',
      dispatchOfWorker: () => undefined,
      dispatchById: () => undefined
    }).pins({
      sessionId: 'chat',
      provider,
      location: { workspaceId: 'folder:bot-home', wslDistro: null }
    })
  expect(pins(change('one'), 'newer-agent')).toBe(true)
  const settle = (accounts: BotAccounts | undefined, provider: string) =>
    changedBotAccounts(accounts, { provider, account: null }, host, providers)
  const settled = settle(change('one'), 'unrecognized')
  expect(settled).toEqual({ acme: 'one', other: null })
  expect(pins(settled, 'newer-agent')).toBe(false)

  // The Orca that knows that provider still refuses it, until its owner settles it too.
  const newer = { ...providers, newer: { ...acme(new Set()).acme!, agents: ['newer-agent'] } }
  const saved = BotAccountsSchema.parse(JSON.parse(JSON.stringify(change(null))))
  expect(pins(saved, 'newer-agent', newer)).toBe(true)
  expect(pins(saved, 'acme-cli', newer)).toBe(false)
  const reset = changedBotAccounts(saved, { provider: 'newer', account: null }, host, newer)
  expect(pins(reset, 'newer-agent', newer)).toBe(false)
  expect(pins(reset, 'other', newer)).toBe(true)
})

it('keeps the chosen accounts out of an agent’s and a plugin’s look at a changed bot', async () => {
  const invite = { kind: 'invite' as const, shareId: 's1', email: 'sam@example.com', addedAt: 1 }
  const bot = makeTestBot({ agent: 'claude', accounts: { claude: 'account-1' }, shares: [invite] })
  const runtime = {
    parts: {
      bots: {
        records: { assertEnabled: () => {}, list: () => [bot], update: async () => bot },
        getConnectorCloud: () => null
      }
    }
  }
  const lookAround = BOT_LOOK_AROUND_METHODS.find(({ name }) => name === 'bots.lookAround.set')!
  const resend = BOT_TEAM_SHARES_METHODS.find(({ name }) => name === 'bots.teamShares.resend')!
  const answer = (method: { handler: unknown }, params: object, as: object) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only the stubbed parts
    (method.handler as (params: object, context: object) => Promise<{ bot: object }>)(
      { botId: bot.id, ...params },
      { runtime, ...as }
    )
  const look = { on: true, every: 'day', weekdaysOnly: false, focus: '' }
  const plugin = { caller: DESKTOP_RPC_CALLER, plugin: { key: 'acme/demo', name: 'Demo' } }
  const agents = await answer(lookAround, look, { caller: LOCAL_CLI_RPC_CALLER })
  expect(agents.bot).toMatchObject({ id: bot.id })
  expect(agents.bot).not.toHaveProperty('accounts')
  expect((await answer(lookAround, look, plugin)).bot).not.toHaveProperty('accounts')
  expect((await answer(resend, { shareId: 's1' }, plugin)).bot).not.toHaveProperty('accounts')
  const owners = await answer(lookAround, look, { caller: DESKTOP_RPC_CALLER })
  expect(owners.bot).toHaveProperty('accounts', { claude: 'account-1' })
})

it.each(['muse', 'claude'])(
  'never names a %s chat on an account its bot no longer has',
  async (provider) => {
    const path = await mkdtemp(join(tmpdir(), 'orca-bot-account-'))
    const accountHome: AgentSessionAccountHome =
      provider === 'claude'
        ? { variable: 'CLAUDE_CONFIG_DIR', path }
        : { variable: 'XDG_DATA_HOME', path }
    const generateText = vi.fn(async (_input: { shouldExecute?: () => boolean }) => 'Named')
    const engine = vi.mocked(generateConversationNameFromContext)
    engine.mockReset().mockResolvedValue({ success: true, name: 'Named' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads only the adapter's generateText
    setStructuredAgentSessionHost({ deps: { adapter: { generateText } } } as never)
    let current = true
    const generate = (resolved: 'account' | 'none', changes: boolean) => {
      current = true
      const { generate: name } = structuredChatNamingDeps(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these settings fall back to defaults
        () => ({ getSettings: () => ({}) }) as never,
        {
          resolveWorkspace: async () => ({ path, executionHostId: LOCAL_EXECUTION_HOST_ID }),
          resolveNamingEnvironment: async () => ({ CLAUDE_CODE_MANAGED_SETTINGS_PATH: path }),
          getAgentEnvResolvers: () => undefined,
          workerTaskTitle: () => null,
          retitleOpenTab: () => {},
          chosenAccounts: {
            pins: () => resolved === 'account' || !current,
            hasAnyChoice: () => true,
            resolve: async () => {
              current = !changes
              return resolved === 'none'
                ? null
                : {
                    accountId: 'one',
                    moves: 'next-start',
                    home: accountHome,
                    current: () => current
                  }
            }
          }
        },
        { warn: () => {}, error: () => {} }
      )
      const location = { workspaceId: 'ws', wslDistro: null }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads only these fields
      const record = { sessionId: 'chat', provider, accountHome, location } as AgentSessionRecord
      return name(record, 'fix the login button', () => true)
    }
    try {
      // Changed while its account was being read, from one account or from the computer's.
      await expect(generate('account', true)).resolves.toBeNull()
      await expect(generate('none', true)).resolves.toBeNull()
      expect(generateText).not.toHaveBeenCalled()
      expect(engine).not.toHaveBeenCalled()

      // Changed after that, while the agent that writes the name starts.
      await expect(generate('account', false)).resolves.toEqual({ name: 'Named' })
      const mayExecute =
        provider === 'claude'
          ? engine.mock.calls[0]?.[3]
          : generateText.mock.calls[0]?.[0].shouldExecute
      expect(mayExecute?.()).toBe(true)
      current = false
      expect(mayExecute?.()).toBe(false)
    } finally {
      setStructuredAgentSessionHost(null)
      await rm(path, { recursive: true, force: true })
    }
  }
)

it('refuses a message when the choice changes while its account is being checked', async () => {
  let current = true
  const accounts = {
    pins: () => true,
    hasAnyChoice: () => true,
    resolve: async () => {
      current = false
      return {
        accountId: 'one',
        moves: 'next-start' as const,
        home: home('one'),
        current: () => current
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the account home is read
  const record = { accountHome: home('one') } as AgentSessionRecord
  await expect(chosenAccountInputRefusal(accounts, record, home('one'))).resolves.toContain(
    'changed'
  )
})

it('sends no conversation for a suggested prompt when its bot has any account choice', async () => {
  type Hook = NonNullable<ReturnType<typeof createHostSidecarPromptSuggestions>>
  const message = (role: 'user' | 'assistant', text: string) => ({
    kind: 'message',
    role,
    blocks: [{ type: 'text', text }]
  })
  const turn = { kind: 'turn', turnId: 't1', state: 'completed', userItemId: 'u1' }
  const commit = { publication: { items: [{ itemId: 't1', body: turn }] } }
  const reads = {
    statusState: async () => ({ pendingPromptIds: [] }),
    runningTurn: async () => null,
    itemBody: async () => message('user', 'fix the login button'),
    continuationContext: async () => ({
      items: [message('user', 'fix the login button'), message('assistant', 'Fixed.')].map(
        (body, sequence) => ({ itemId: `i${sequence}`, sequence, body })
      )
    }),
    threadGoalSource: async () => null
  }
  const sentBy = async (accounts: BotAccounts | undefined, sessionId = 'home-chat') => {
    const worker = { id: 'd1', creator_orca_session_id: 'home-chat' }
    const generateText = vi.fn(async () => 'Now add a test')
    const read = vi.fn(reads.continuationContext)
    const published = vi.fn()
    const location = {
      workspaceId: sessionId === 'home-chat' ? 'folder:bot-home' : 'repo::/w1',
      wslDistro: null
    }
    const suggestions = createHostSidecarPromptSuggestions(
      {
        sidecarPromptSuggestions: {
          isEnabled: () => true,
          getSettings: () => ({
            nativeChatPromptSuggestionPredictor: { mode: 'agent', agentId: 'grok' }
          })
        },
        chosenAccounts: new BotSessionAccounts({
          bots: () => [{ id: 'bot', name: 'Bot', folderWorkspaceId: 'bot-home', accounts }],
          accounts: { settings: () => ({}), launchEnv: () => ({}) },
          groupSeatBotId: () => undefined,
          chatRoot: (id) => id,
          workspaceOfSession: () => 'folder:bot-home',
          dispatchOfWorker: (id) =>
            id === 'worker'
              ? { ...worker, creator_pane_key: null, creator_dispatch_id: null }
              : undefined,
          dispatchById: () => undefined
        }),
        resolveWorkspacePath: async () => '/work'
      },
      {
        getRecord: () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: suggestions read only these fields
          ({
            sessionId,
            provider: 'grok',
            accountHome: home('one'),
            location
          }) as AgentSessionRecord
      },
      { generateText },
      () => ({ hasChildWorkOpen: () => false, publishPromptSuggestion: published })
    )!
    suggestions.interestChanged(sessionId, true)
    suggestions.observeCommit(
      sessionId,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: suggestions use only these reads
      { reads: { ...reads, continuationContext: read } } as unknown as Parameters<
        Hook['observeCommit']
      >[1],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the published items are read
      commit as unknown as Parameters<Hook['observeCommit']>[2]
    )
    // Every stubbed step settles in microtasks.
    await new Promise((resolve) => setImmediate(resolve))
    suggestions.dispose()
    return [read, generateText, published].map(({ mock }) => mock.calls.length)
  }
  await expect(sentBy(undefined)).resolves.toEqual([1, 1, 1])
  await expect(sentBy(undefined, 'worker')).resolves.toEqual([1, 1, 1])
  // The choice need not be for the chat's own agent, nor one this Orca knows.
  await expect(sentBy({ claude: 'one' })).resolves.toEqual([0, 0, 0])
  await expect(sentBy({ claude: 'one' }, 'worker')).resolves.toEqual([0, 0, 0])
  await expect(sentBy(BotAccountsSchema.parse('damaged'))).resolves.toEqual([0, 0, 0])
})

it('starts no goal and no compaction on an agent that left its bot’s account', async () => {
  let wrong: string | null = 'Not on the chosen account.'
  const changeThreadGoal = vi.fn(async () => ({ ok: true }))
  const compact = vi.fn(async () => ({ state: 'admitted' }))
  const settleCommand = vi.fn(async (_settled: object) => {})
  const work = {
    activeTurn: null,
    liveFence: null,
    restatedSubmissions: [],
    commandAdmission: { promptPending: false, handoverOwesSend: false }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a goal status change and a compaction read only these fields
  const ctx = {
    sessionId: 'chat',
    fence: 1,
    agent: 'muse',
    adapter: { changeThreadGoal, compact },
    agents: {
      capabilities: () => ({ threadGoal: true, compact: true }),
      definition: () => undefined
    },
    record: () => ({ provider: 'muse', lease: {} }),
    childWork: () => [],
    childWorkOpen: () => false,
    readWork: async () => ({ state: work }),
    journal: {
      cursor: () => ({ epoch: 'e', sequence: 1 }),
      openCommand: async () => ({ turn: {}, running: {} }),
      settleCommand
    },
    wrongAccount: async () => wrong
  } as unknown as Parameters<typeof performThreadGoalChange>[0] &
    Parameters<typeof handOverStructuredAgentSessionCommand>[0]
  const goal = (status: 'active' | 'paused') =>
    performThreadGoalChange(ctx, {
      clientOperationId: 'op',
      change: { kind: 'status', status },
      wrongAccount: async () => wrong
    })
  const compaction = () =>
    handOverStructuredAgentSessionCommand(
      ctx,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a compaction reads only these fields
      { clientMessageId: 'm1', submittedAt: 1 } as Parameters<
        typeof handOverStructuredAgentSessionCommand
      >[1],
      { kind: 'message', role: 'user', blocks: [], command: { name: 'compact' } }
    )
  await expect(goal('active')).resolves.toMatchObject({ ok: false })
  await compaction()
  expect(changeThreadGoal).not.toHaveBeenCalled()
  expect(compact).not.toHaveBeenCalled()
  expect(JSON.stringify(settleCommand.mock.calls)).toContain('Not on the chosen account.')

  // Stopping a goal starts no work, so it always goes through.
  await expect(goal('paused')).resolves.toMatchObject({ ok: true })
  wrong = null
  await expect(goal('active')).resolves.toMatchObject({ ok: true })
  await compaction()
  expect(changeThreadGoal).toHaveBeenCalledTimes(2)
  expect(compact).toHaveBeenCalledOnce()
})

it('never names a chat with an API key that would replace its bot’s account', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-bot-account-'))
  try {
    const chosen: AgentSessionAccountHome = { variable: 'CLAUDE_CONFIG_DIR', path }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads only these fields
    const record = { provider: 'claude', accountHome: chosen } as AgentSessionRecord
    // Else a policy on the computer running this decides the answer.
    const managed = { CLAUDE_CODE_MANAGED_SETTINGS_PATH: path }
    const target = (env: Record<string, string>) =>
      chatNamingAgentTarget(record, path, async () => ({ ...managed, ...env }), {}, chosen)
    await expect(target({ ANTHROPIC_API_KEY: 'sk-test' })).resolves.toBeNull()
    await expect(target({})).resolves.toMatchObject({ env: { CLAUDE_CONFIG_DIR: path } })
    await writeFile(join(path, 'managed-settings.json'), '{"apiKeyHelper":"print-key"}')
    await expect(target({})).resolves.toBeNull()
  } finally {
    await rm(path, { recursive: true, force: true })
  }
})

// A teammate's Connectors tab lists what the owner's lists: the rows come from the agent as
// `bots.list` gives it and from its tools and Composio sign-ins, each read through the real dispatcher.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi, onTestFinished } from 'vitest'
import type { BotTools, BotToolProblem } from '#shared/bot-tools'
import type { ComposioConnection } from '#shared/composio/composio-apps'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { loadAllRpcMethods } from '../../runtime/rpc/methods/rpc-method-registry'
import { composioBotsOf } from '../../runtime/rpc/methods/bots/composio/bots-composio'
import { botShareCallerScopeOf } from '../../runtime/rpc/server/pairing/device-principal'
import type { BotShareDevice } from '../../runtime/rpc/server/pairing/bot-share-device-store'
import type * as BotToolsHost from '../tools/bot-tools-host'
import type * as BotToolsFile from '../tools/bot-tools-file'
import type * as BotChatSession from '../chats/bot-chat-session'
import type * as BotChatStatusLine from '../chats/bot-chat-status-line'
import { botHomeKey, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import { composioSetupHomes } from '../../composio/composio-setup-homes'
import type * as setupHomes from '../../composio/composio-setup-homes'
import { makeTestBot } from '../core/bot.test-fixture'
import { applyBotUpdates } from '#shared/rpc-contract/bots-params'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import {
  BOT_WAKE_CONNECTION_FIELDS,
  type Bot,
  type BotWakeConnectionField
} from '#shared/bot-types'
import { CONNECTOR_SOURCES } from '#shared/connectors/external-conversation-link'
import { startLarkQrSession } from '../../lark/lark-setup-service'
import type * as larkRegister from '../../lark/lark-register-client'
import { beginLarkRegistration } from '../../lark/lark-register-client'
import { LarkApiError } from '../../lark/lark-http-transport'
import { startTelegramPairing } from '../../telegram/telegram-setup-service'
import { DECLARED_RPC_CALLERS } from '../../runtime/rpc/callers/declared-rpc-callers.generated'
import { runBotsDbWorkerInProcess } from '../work/bot-work-worker.test-fixture'
import { closeBotsDbStores } from '../db-worker/bots-db-worker-entry'
import { withInMemorySessions } from '../../runtime/construction/test-context/in-memory-session-store-fixture'

vi.hoisted(() => {
  vi.stubGlobal('ORCA_CHAT_APP_PLUGINS', 'main')
})
const ALL_RPC_METHODS = await loadAllRpcMethods()

// Setup Homes kept in a folder of the test's own, as a restart reads them back.
const homesFile = vi.hoisted(() => ({ path: '' }))
vi.mock('../../composio/composio-setup-homes', async (importOriginal) => {
  const real = await importOriginal<typeof setupHomes>()
  let kept: InstanceType<typeof real.ComposioSetupHomes> | null = null
  return {
    ...real,
    composioSetupHomes: () => (kept ??= new real.ComposioSetupHomes(() => homesFile.path)),
    restartSetupHomes: () => {
      kept = null
    }
  }
})
// What reached each chat: a turn by whose Home it went to, a line or card by its session.
const reached = vi.hoisted((): { list: string[] } => ({ list: [] }))
vi.mock('../chats/bot-chat-session', async (importOriginal) => ({
  ...(await importOriginal<typeof BotChatSession>()),
  runtimeBotChats: () => ({
    sendToChat: async (_botId: string, of: BotHomeOf, line: string) => {
      reached.list.push(`turn in ${botHomeKey(of)}: ${line}`)
      return { sessionId: '' }
    }
  })
}))
vi.mock('../chats/bot-chat-status-line', async (importOriginal) => ({
  ...(await importOriginal<typeof BotChatStatusLine>()),
  noteInChat: (chat: string, text: string) => reached.list.push(`${chat}: ${text}`),
  writeInChat: (chat: string, body: { text: string }) => reached.list.push(`${chat}: ${body.text}`)
}))
vi.mock('../../lark/lark-register-client', async (importOriginal) => ({
  ...(await importOriginal<typeof larkRegister>()),
  beginLarkRegistration: vi.fn(async () => ({
    deviceCode: 'device',
    verificationUriComplete: 'https://accounts.example/qr',
    intervalSec: 5,
    expiresAt: 4_000_000_000_000,
    region: 'lark',
    pollRegion: 'feishu'
  }))
}))
vi.mock('../tools/bot-tools-host', async (importOriginal) => ({
  ...(await importOriginal<typeof BotToolsHost>()),
  listBotTools: vi.fn(async (): Promise<BotTools> => ({
    agent: 'claude',
    own: [
      {
        name: 'vercel',
        detail: 'https://mcp.vercel.com/?key=k',
        remote: true,
        signIn: { state: 'signed-in', limited: false }
      }
    ],
    inherited: []
  })),
  botToolProblems: vi.fn(async (): Promise<Record<string, BotToolProblem>> => ({}))
}))
vi.mock('../tools/bot-tools-file', async (importOriginal) => ({
  ...(await importOriginal<typeof BotToolsFile>()),
  readBotToolServers: vi.fn(async () => [])
}))

const AGENT: Bot = makeTestBot({
  id: 'bot-shared',
  agent: 'claude',
  folderWorkspaceId: 'home-shared',
  members: [{ id: 'U1', name: 'Sam', source: 'slack', workspaceId: 'T1' }],
  slack: { appId: 'A1', teamId: 'T1', ownerUserId: 'owner-user' },
  slackApps: [
    { appId: 'A1', teamId: 'T1', ownerUserId: 'owner-user' },
    { appId: 'A2', teamId: 'T2', ownerUserId: 'owner-user' }
  ],
  linear: { workspaceId: 'L1', workspaceName: 'Acme', urlKey: 'acme' },
  linearWorkspaces: [{ workspaceId: 'L1', workspaceName: 'Acme', urlKey: 'acme' }],
  github: { removedInstallationIds: ['9'] },
  google: true
})
const SIGN_INS: ComposioConnection[] = [
  { id: 'c1', app: 'notion', name: 'Notion', status: 'active', label: 'owner@acme.dev' }
]
const device: BotShareDevice = {
  deviceId: 'share-device',
  scope: 'runtime',
  devicePublicKeyB64: '',
  pairedAt: 1,
  botId: AGENT.id,
  accountId: 'acct-mate'
}
const TEAMMATE = botShareCallerScopeOf(device, [BOTS_SHARE_WORKSPACES_CAPABILITY], 'full')

let runtime: OrcaRuntimeService
let dispatcher: RpcDispatcher

/** A partial fake: only the fields the code under test reads. */
function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fake carries only the fields the code under test reads.
  return value as T
}

const hasBots = (...bots: Bot[]) => vi.mocked(runtime.parts.bots.records.list).mockReturnValue(bots)
beforeEach(() => {
  runBotsDbWorkerInProcess()
  runtime = new OrcaRuntimeService(
    fake(withInMemorySessions({ getBots: () => [AGENT], getSettings: () => ({}) }))
  )
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([AGENT])
  vi.spyOn(runtime.parts.bots.records.ownerOffers, 'of').mockReturnValue(undefined)
  vi.spyOn(runtime.parts.bots.records.ownerOffers, 'standing').mockReturnValue({
    canAsk: false,
    offer: undefined,
    canAnswer: false,
    declined: undefined
  })
  const composio = composioBotsOf(runtime)
  const pending = [{ app: 'jira', url: 'https://connect.composio.dev/secret', startedAt: 1 }]
  vi.spyOn(composio, 'connections').mockResolvedValue({ connections: SIGN_INS, pending })
  vi.spyOn(composio, 'status').mockResolvedValue({ key: 'ok', limit: null, added: true })
  dispatcher = new RpcDispatcher({ runtime, methods: ALL_RPC_METHODS })
})

afterEach(() => {
  vi.useRealTimers()
  closeBotsDbStores()
  vi.restoreAllMocks()
})

async function call(
  scope: RpcCallerScope | undefined,
  method: string,
  params: unknown,
  agent?: true
): Promise<unknown> {
  const response = await dispatcher.dispatch(
    { id: 'r', authToken: '', method, params },
    {
      callerScope: scope,
      pairedDeviceId: 'share-device',
      clientKind: 'runtime',
      caller: { kind: 'paired-device', deviceId: 'share-device', ...(agent ? { agent } : {}) }
    }
  )
  if (!response.ok) {
    throw new Error(`${method}: ${response.error.message}`)
  }
  return response.result
}

it('never hands a teammate the link owner’s account, a sign-in link or a tool’s address', async () => {
  const seen = JSON.stringify([
    await call(TEAMMATE, 'bots.list', {}),
    await call(TEAMMATE, 'bots.tools.list', { botId: AGENT.id }),
    await call(TEAMMATE, 'bots.composio.connections', { botId: AGENT.id })
  ])
  expect(seen).not.toContain('owner-user')
  expect(seen).not.toContain('connect.composio.dev')
  expect(seen).not.toContain('mcp.vercel.com')
})

it('sends a teammate only the GitHub login each org’s row names, and nothing while the agent is off GitHub', async () => {
  const login = (userId: string, name: string, ...installations: string[]) => ({
    userId,
    login: name,
    installations,
    defaultBotId: 'owners-other-agent'
  })
  const org = (installationId: string) => ({
    installationId,
    accountLogin: `org-${installationId}`,
    repositories: [{ fullName: `org-${installationId}/tides` }]
  })
  const value = {
    installUrl: 'https://github.example/install',
    account: { userId: '101', login: 'mara-private' },
    accounts: [
      login('101', 'mara-private'),
      login('102', 'mara-lin', '7'),
      login('103', 'mara-late', '7', '9')
    ],
    installations: [org('7'), org('9')],
    defaultBotId: 'owners-other-agent'
  }
  vi.spyOn(runtime.parts.bots, 'getConnectorCloud').mockReturnValue(
    fake({ call: async () => ({ ok: true, value }), signedInAccount: () => 'owner' })
  )
  const shown = { userId: '102', login: 'mara-lin' }
  expect(await call(TEAMMATE, 'bots.github.state', null)).toEqual({
    ok: true,
    value: {
      installUrl: '',
      account: shown,
      accounts: [{ ...shown, installations: ['7'], defaultBotId: null }],
      installations: [org('7'), { ...org('9'), repositories: [] }],
      defaultBotId: null
    }
  })
  const withRemoved = async (...removedInstallationIds: string[]) => {
    hasBots({ ...AGENT, github: { removedInstallationIds } })
    return call(TEAMMATE, 'bots.github.state', null)
  }
  expect(await withRemoved()).toMatchObject({
    value: {
      accounts: [
        { ...shown, installations: ['7'] },
        { userId: '103', login: 'mara-late', installations: ['9'] }
      ],
      installations: [org('7'), org('9')]
    }
  })
  // In no org, GitHub's own row names the first login and every org's repositories.
  expect(await withRemoved('7', '9')).toMatchObject({
    value: {
      accounts: [{ userId: '101', login: 'mara-private' }],
      installations: [org('7'), org('9')]
    }
  })
  hasBots({ ...AGENT, github: null })
  expect(JSON.stringify(await call(TEAMMATE, 'bots.github.state', null))).not.toMatch(/mara|org-/)
})

it('sends a teammate only the Linear workspaces and Discord servers the agent is in, and the account shown there', async () => {
  const workspace = (workspaceId: string, userName: string) => ({
    workspaceId,
    name: `space-${workspaceId}`,
    urlKey: `space-${workspaceId}`,
    installed: true,
    userId: `user-${workspaceId}`,
    userName,
    defaultBotId: null
  })
  const [shownId, otherId] = ['100000000000000001', '100000000000000002']
  const [inGuild, otherGuild] = ['200000000000000001', '200000000000000002']
  const account = (userId: string, username: string) => ({ userId, username, displayName: '' })
  const guild = (guildId: string, name: string, userIds: string[]) => ({
    guildId,
    name,
    installed: true,
    joined: true,
    defaultBotId: null,
    defaultBotByUserId: Object.fromEntries(userIds.map((userId) => [userId, AGENT.id])),
    connectedAt: 1
  })
  const linear = {
    installUrl: 'https://linear.example/install',
    workspaces: [workspace('L1', 'Mara Lin'), workspace('L2', 'mara-private')]
  }
  const discord = {
    allowed: true,
    canInstall: true,
    accounts: [account(shownId, 'mara-lin'), account(otherId, 'mara-private')],
    defaultBotId: AGENT.id,
    guilds: [
      guild(inGuild, 'Tides', [shownId, otherId]),
      guild(otherGuild, 'mara-private-server', [shownId])
    ]
  }
  vi.spyOn(runtime.parts.bots, 'getConnectorCloud').mockReturnValue(
    fake({
      call: async (path: string) => ({
        ok: true,
        value: path.includes('linear') ? linear : discord
      }),
      signedInAccount: () => 'owner'
    })
  )
  const discordServers = [{ guildId: inGuild, guildName: 'Tides' }]
  hasBots({ ...AGENT, discordServers })
  expect.soft(await call(TEAMMATE, 'bots.linear.state', null)).toEqual({
    ok: true,
    value: { installUrl: '', workspaces: [workspace('L1', 'Mara Lin')] }
  })
  expect.soft(await call(TEAMMATE, 'bots.discord.state', null)).toEqual({
    ok: true,
    value: {
      allowed: false,
      canInstall: false,
      accounts: [account(shownId, 'mara-lin')],
      defaultBotId: AGENT.id,
      guilds: [guild(inGuild, 'Tides', [shownId])]
    }
  })
  hasBots({ ...AGENT, linear: null, linearWorkspaces: [], discordServers: [] })
  for (const method of ['bots.linear.state', 'bots.discord.state']) {
    expect
      .soft(JSON.stringify(await call(TEAMMATE, method, null)))
      .not.toMatch(/mara|space-|Tides|bot-shared/i)
  }
})

/** One teammate act, watched from the owner's side: his window, desktop and phones get nothing. */
async function ownerUntouchedBy(act: () => Promise<unknown>): Promise<void> {
  const probe = ownerWindowProbe(runtime, fake({}), 'folder:home-shared')
  try {
    await act()
    expect(probe.relays.filter((relay) => relay.name !== 'sleepingMailChanged')).toEqual([])
  } finally {
    probe.close()
  }
}

it('lets a teammate change the shared agent’s connectors as its owner does, and no other agent’s', async () => {
  const disconnect = vi.spyOn(composioBotsOf(runtime), 'disconnect').mockResolvedValue(undefined)
  await ownerUntouchedBy(() =>
    call(TEAMMATE, 'bots.composio.disconnect', { botId: AGENT.id, accountId: 'c1' })
  )
  expect(disconnect).toHaveBeenCalledWith(AGENT.id, 'c1')
  await expect(
    call(TEAMMATE, 'bots.composio.disconnect', { botId: 'owners-other-agent', accountId: 'c1' })
  ).rejects.toThrow()
  expect(disconnect).toHaveBeenCalledTimes(1)
})

/** Whether a teammate's call is refused at the door; null once it reaches its handler (whatever it answers). */
async function refusalOf(method: string, params: unknown): Promise<string | null> {
  const response = await dispatcher.dispatch(
    { id: 'r', authToken: '', method, params },
    {
      callerScope: TEAMMATE,
      pairedDeviceId: 'share-device',
      clientKind: 'runtime',
      caller: { kind: 'paired-device', deviceId: 'share-device' }
    }
  )
  const refused =
    !response.ok &&
    (response.error.code === 'forbidden' || response.error.message === 'method_not_found')
  return refused ? 'refused' : null
}

it('holds a teammate’s connector calls made as the owner’s to the shared agent', async () => {
  expect(await refusalOf('bots.googleSetup.read', { botId: 'owners-other-agent' })).toBe('refused')
  expect(await refusalOf('bots.googleSetup.read', { botId: AGENT.id })).toBeNull()
  expect(await refusalOf('google.bot.set', { botId: 'owners-other-agent', on: false })).toBe(
    'refused'
  )
  // A webhook of an agent this host doesn't share, and an agent's own token.
  expect(await refusalOf('webhooks.pause', { hookId: 'wh_0123456789abcdef', paused: true })).toBe(
    'refused'
  )
  expect(await refusalOf('bots.googleSetup.read', { botToken: 'agent-token' })).toBe('refused')
  // Account-wide actions reach the owner's other agents too, so they stay his, even named for this one.
  for (const method of [
    'bots.slack.saveGrant',
    'bots.slack.forgetGrant',
    'bots.connect.start',
    'bots.connect.wait',
    'bots.connect.cancel',
    'bots.connect.redeem',
    'bots.linear.unlink',
    'bots.github.unlink',
    'bots.composio.removeKey',
    'bots.composio.setKey',
    'google.client.import',
    'google.client.export',
    'bots.tools.setHostMcpServers',
    'bots.tools.details',
    'bots.github.users',
    'bots.linear.setDefaultBot',
    'bots.github.setDefaultBot'
  ]) {
    expect([method, await refusalOf(method, { botId: AGENT.id })]).toEqual([method, 'refused'])
  }
  // Linear member lookup stays bounded to the shared agent's own Linear workspaces.
  expect(
    await refusalOf('bots.linear.members', { workspaceId: 'owners-other-linear', query: 'a' })
  ).toBe('refused')
  expect(await refusalOf('bots.linear.members', { workspaceId: 'L1', query: 'a' })).toBeNull()
})

it('holds a teammate’s Slack member lookup to the shared agent’s own Slack workspaces', async () => {
  expect(
    await refusalOf('bots.slack.members', { botId: AGENT.id, teamId: 'T-OTHER', query: 'a' })
  ).toBe('refused')
  for (const teamId of ['T1', 'T2', undefined]) {
    expect(
      await refusalOf('bots.slack.members', { botId: AGENT.id, teamId, query: 'a' })
    ).toBeNull()
  }
})

it('refuses a teammate “Link Orca account” in Teams, which links the owner’s account, and shows them the company by its name', async () => {
  const handled = vi.spyOn(runtime.parts.bots, 'getConnectorCloud').mockReturnValue(null)
  // Called straight, whatever a screen hides.
  expect(await refusalOf('bots.teams.linkMe', { pressed: 'sealed' })).toBe('refused')
  expect(handled).not.toHaveBeenCalled()
  const company = {
    companyId: '11111111-0000-4000-8000-000000000000',
    state: 'installed',
    since: 1
  }
  const bot = makeTestBot({
    ...AGENT,
    teamsCompanies: [fake({ ...company, domain: 'acme.example' })]
  })
  hasBots(bot)
  expect(await call(TEAMMATE, 'bots.list', {})).toMatchObject({
    bots: [{ teamsCompanies: [{ ...company, domain: 'acme.example' }] }]
  })
})

it('refuses a teammate’s bots.update changes to Who can ask removals, mirrors, or connector bindings', async () => {
  const updateSpy = vi.spyOn(runtime.parts.bots.records, 'update')
  const forbidden: Record<string, unknown>[] = [
    { removeMember: { id: 'U1', source: 'slack' } },
    { removeMembers: [{ id: 'U1', source: 'slack' }] },
    { slackMirror: true },
    { slack: { appId: 'A1', teamId: 'T-OTHER' } },
    { slackApps: [{ appId: 'A1', teamId: 'T-OTHER' }] },
    { linear: { workspaceId: 'W-OTHER', workspaceName: 'Other' } },
    { linearWorkspaces: [{ workspaceId: 'W-OTHER', workspaceName: 'Other' }] },
    { github: { removedInstallationIds: [] } },
    { discordServers: [{ guildId: '123456789012345678', guildName: 'Other' }] },
    { larkApps: [{ appId: 'L1', region: 'lark' }] }
  ]
  for (const updates of forbidden) {
    await expect(call(TEAMMATE, 'bots.update', { botId: AGENT.id, updates })).rejects.toThrow(
      /Only (?:the|your) owner/
    )
  }
  expect(updateSpy).not.toHaveBeenCalled()
})

it('answers a pressed card only in the presser’s Home, and holds an app for one person at a time', async () => {
  vi.useFakeTimers()
  const folder = mkdtempSync(join(tmpdir(), 'composio-homes-'))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  homesFile.path = join(folder, 'homes.json')
  const shared: Bot = {
    ...AGENT,
    chatSessionId: 'owner-home',
    shares: [
      {
        kind: 'account',
        shareId: 'share-1',
        accountId: 'acct-mate',
        email: 'mate@example.com',
        addedAt: 1,
        acceptedAt: 1,
        level: 'admin',
        homeSessionId: 'mate-home'
      }
    ]
  }
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([shared])
  const composio = composioBotsOf(runtime)
  vi.spyOn(composio, 'ensureTool').mockResolvedValue('session')
  const connectLink = vi.fn(async () => ({ url: 'https://link.example', accountId: 'new' }))
  const cleaned = Promise.withResolvers<void>()
  const disconnectOthers = vi.fn(() => cleaned.promise)
  const signedIn = { id: 'new', app: 'notion', name: 'Notion', status: 'active', label: null }
  vi.spyOn(composio, 'withKey').mockImplementation((work) =>
    work(fake({ connectLink, connection: async () => signedIn, disconnectOthers }), {
      key: '',
      project: ''
    })
  )
  const app = { botId: AGENT.id, app: 'notion' }
  const press = (scope?: RpcCallerScope, agent?: true) =>
    call(
      scope,
      'bots.composio.connect',
      { ...app, card: { name: 'Notion', sessionId: 'owner-home' } },
      agent
    )
  const cancel = (scope?: RpcCallerScope, agent?: true) =>
    call(scope, 'bots.composio.cancelConnect', app, agent)
  const answers = (home: string, of: string) => [
    `${home}: Notion connected`,
    `${home}: Notion is connected through Composio.`,
    `turn in ${of}: Card composio-setup/connect answered: notion connected`
  ]

  // A link that fails gives the app back.
  connectLink.mockRejectedValueOnce(new Error('down'))
  await expect(press(TEAMMATE)).rejects.toThrow('down')
  const link = Promise.withResolvers<{ url: string; accountId: string }>()
  connectLink.mockReturnValueOnce(link.promise)
  const owner = press()
  await vi.waitFor(() => expect(connectLink).toHaveBeenCalledTimes(2))
  await expect(press(TEAMMATE)).rejects.toThrow('Someone else is signing in')
  link.resolve({ url: 'https://link.example', accountId: 'new' })
  await owner
  for (const agent of [undefined, true] as const) {
    await expect(press(TEAMMATE, agent)).rejects.toThrow('Someone else is signing in')
    await expect(cancel(TEAMMATE, agent)).rejects.toThrow('Someone else is signing in')
  }
  expect(connectLink).toHaveBeenCalledTimes(2)
  await composioSetupHomes().set(AGENT.id, { accountId: 'acct-mate' })
  await vi.advanceTimersByTimeAsync(2_000)
  // Finished, but its cleanup would still take a new account.
  await expect(press(TEAMMATE)).rejects.toThrow('Someone else is signing in')
  cleaned.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(reached.list.splice(0)).toEqual(answers('owner-home', 'owner'))

  await composioSetupHomes().set(AGENT.id, 'owner')
  // Their own they may cancel, and the owner anyone's.
  for (const canceller of [TEAMMATE, undefined]) {
    await press(TEAMMATE)
    await cancel(canceller)
  }
  await press(TEAMMATE, true)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(reached.list).toEqual(answers('mate-home', 'account:acct-mate'))
})

// Each value the owner's record or host holds that no teammate may read says SECRET.
const TEAMS_COMPANY = '11111111-1111-4111-8111-111111111111'
const LINKS: { [Field in BotWakeConnectionField]-?: Bot[Field] } = {
  slack: { appId: 'A1', teamId: 'T1', ownerUserId: 'SECRET' },
  slackApps: [{ appId: 'A1', teamId: 'T1', ownerUserId: 'SECRET' }],
  linear: { workspaceId: 'L1', workspaceName: 'Acme', ownerUserId: 'SECRET' },
  linearWorkspaces: [{ workspaceId: 'L1', workspaceName: 'Acme', ownerUserId: 'SECRET' }],
  github: {},
  discordServers: [{ guildId: '123456789012345678', guildName: 'Acme', ownerUserId: 'SECRET' }],
  teamsCompanies: [
    { companyId: TEAMS_COMPANY, state: 'installed', since: 1, ownerUserId: 'SECRET' }
  ],
  telegramBots: [{ telegramBotId: '7001', botUsername: 'scout_bot', ownerUserId: 'SECRET' }],
  larkApps: [{ appId: 'cli_shared', region: 'lark', ownerUserId: 'SECRET' }],
  pluginAccounts: [{ id: 'acme.my-app/my-app//7', pluginKey: 'acme.my-app', appName: 'My App' }]
}
const OTHER: Bot = makeTestBot({
  id: 'owners-other-agent',
  telegramBots: [{ telegramBotId: '7002', botUsername: 'other_bot' }],
  larkApps: [{ appId: 'cli_other', region: 'lark' }],
  teamsCompanies: [
    { companyId: '22222222-2222-4222-8222-222222222222', state: 'installed', since: 1 }
  ]
})
const LINKED: Bot = { ...AGENT, ...LINKS }

/** Two agents of the owner on one computer, each with its own Telegram bot and Lark app. */
function twoLinkedAgents(): void {
  hasBots(LINKED, OTHER)
  const telegram = (telegramBotId: string, botId: string) => ({
    telegramBotId,
    botId,
    botUsername: `${botId}_bot`,
    ownerTelegramUserId: '9',
    ownerName: 'Maya',
    pollState: 'connected',
    lastError: 'SECRET error words',
    futureField: 'SECRET'
  })
  const lark = (appId: string, botId: string) => ({
    appId,
    botId,
    region: 'lark',
    appSecret: 'SECRET',
    pairingCode: '482913',
    wsState: 'failed',
    wsFailureReason: 'other',
    wsFailureDetail: 'SECRET SDK words',
    wsHistory: [{ at: 1, state: 'failed', reason: 'SECRET' }],
    apiErrors: [
      { at: 1, path: '/im/v1/messages?token=SECRET', httpStatus: 400, code: 1, message: 'SECRET' }
    ]
  })
  Reflect.set(runtime.parts.bots, 'telegramHost', {
    listBotStatuses: () => [telegram('7001', LINKED.id), telegram('7002', OTHER.id)],
    getCredential: () => ({ botToken: '7001:SECRET', ownerUserId: '9', canJoinGroups: true }),
    getPollerDiagnostics: () => ({
      pollState: 'failed',
      lastError: 'CANTOPEN: /Users/SECRET/orca.db',
      transitions: [{ at: 1, from: 'connected', to: 'failed', reason: 'SECRET proxy' }],
      apiErrors: [{ at: 1, method: 'getMe', httpStatus: 401, kind: 'unauthorized', url: 'SECRET' }]
    })
  })
  Reflect.set(runtime.parts.bots, 'larkHost', {
    listAppStates: async () => [lark('cli_shared', LINKED.id), lark('cli_other', OTHER.id)],
    credentialStore: { getApp: async () => ({ botId: LINKED.id, ownerOpenId: 'ou_1' }) },
    router: { clearPairingCode: () => {} }
  })
}

it('shows a teammate every connector the shared agent has, so a new one can’t be forgotten', async () => {
  twoLinkedAgents()
  const { bots } = fake<{ bots: Bot[] }>(await call(TEAMMATE, 'bots.list', {}))
  expect(bots).toHaveLength(1)
  for (const field of BOT_WAKE_CONNECTION_FIELDS) {
    expect([field, bots[0]?.[field]]).toEqual([field, expect.anything()])
  }
  // iMessage answers only the owner's own phone number, so it has no teammate view.
  for (const source of CONNECTOR_SOURCES.filter((entry) => entry !== 'imessage')) {
    const method = `bots.${source}.state`
    const params = ['slack', 'teams'].includes(source) ? { botId: LINKED.id } : null
    expect([method, await refusalOf(method, params)]).toEqual([method, null])
  }
})

it('reads the shared agent’s Telegram and Lark links alone, with no key or error words', async () => {
  twoLinkedAgents()
  const telegram = await call(TEAMMATE, 'bots.telegram.state', null)
  const lark = await call(TEAMMATE, 'bots.lark.state', null)
  expect(telegram).toMatchObject({
    value: { bots: [{ telegramBotId: '7001', pollState: 'connected', ownerName: 'Maya' }] }
  })
  // With the pairing code: a teammate may finish the setup.
  expect(lark).toMatchObject({
    value: { apps: [{ appId: 'cli_shared', wsState: 'failed', pairingCode: '482913' }] }
  })
  const exports = [
    await call(TEAMMATE, 'bots.telegram.exportDiagnostics', { telegramBotId: '7001' }),
    await call(TEAMMATE, 'bots.lark.exportDiagnostics', { appId: 'cli_shared' })
  ]
  expect(exports).toMatchObject([{ ok: true }, { ok: true }])
  expect(JSON.stringify(exports[0])).toContain('unauthorized')
  const paired = await call(TEAMMATE, 'bots.lark.completePairing', { appId: 'cli_shared' })
  expect(paired).toMatchObject({ value: { paired: true, app: { appId: 'cli_shared' } } })
  vi.mocked(beginLarkRegistration).mockRejectedValueOnce(new Error('SECRET proxy refused'))
  const failed = await call(TEAMMATE, 'bots.lark.startQr', { botId: LINKED.id, region: 'lark' })
  expect(failed).toEqual({ ok: false, error: 'connect_failed' })
  const seen = JSON.stringify([
    telegram,
    lark,
    exports,
    paired,
    await call(TEAMMATE, 'bots.list', {})
  ])
  expect(seen).not.toContain('SECRET')
  // Quoted, as a clock reading may hold the same digits.
  expect(seen).not.toMatch(/7002\\?"|cli_other|owners-other-agent/)
})

it('answers a teammate’s Check again without Lark’s own words when Lark fails', async () => {
  twoLinkedAgents()
  const refused = { httpStatus: 500, code: 1, apiMessage: 'SECRET words', path: '/bot/v3/info' }
  const probeAccess = vi.fn().mockRejectedValue(new LarkApiError(refused))
  Reflect.set(runtime.parts.bots.larkHost!, 'getRestClient', () => ({ probeAccess }))
  const answer = { ok: false, error: 'connect_failed' }
  expect(await call(TEAMMATE, 'bots.lark.checkApproval', { appId: 'cli_shared' })).toEqual(answer)
  // Orca's own code stays: the setup window stops asking on it.
  probeAccess.mockRejectedValueOnce(new Error('not_connected'))
  expect(await call(TEAMMATE, 'bots.lark.checkApproval', { appId: 'cli_shared' })).toEqual({
    ok: false,
    error: 'not_connected'
  })
  // A code nobody at Orca gave, too.
  probeAccess.mockRejectedValue(new Error('secret_proxy_7'))
  expect(await call(TEAMMATE, 'bots.lark.checkApproval', { appId: 'cli_shared' })).toEqual(answer)
})

it('holds every connector call a teammate may make to the shared agent', async () => {
  hasBots(LINKED, OTHER)
  const pairingOf = async (bot: Bot): Promise<string> => {
    const pairingId = `pairing-${bot.id}`
    const value = { pairingId, suggestedUsername: '', deepLink: '', expiresAt: 4_000_000_000_000 }
    await startTelegramPairing(fake({ startPairing: async () => ({ ok: true, value }) }), bot)
    return pairingId
  }
  const qrOf = async (bot: Bot): Promise<string> => {
    const started = await startLarkQrSession(bot, 'lark')
    return started.ok ? started.value.sessionId : ''
  }
  const own = { botId: LINKED.id }
  const ids = async (bot: Bot) => ({
    agent: { botId: bot.id },
    tg: { telegramBotId: bot.telegramBots![0]!.telegramBotId },
    lark: { appId: bot.larkApps![0]!.appId },
    teams: { companyId: bot.teamsCompanies![0]!.companyId },
    pairing: { pairingId: await pairingOf(bot) },
    qr: { sessionId: await qrOf(bot) }
  })
  type Ids = Awaited<ReturnType<typeof ids>>
  const manual = { region: 'lark', appSecret: 's', appId: 'cli_new' }
  // Every id each call takes: naming the other agent by any one of them is refused.
  const calls: Record<string, ((of: Ids) => object)[]> = {
    'bots.connection.set': [(of) => ({ ...of.agent, source: 'linear', id: 'L1', on: false })],
    'bots.telegram.startPairing': [(of) => of.agent],
    'bots.telegram.pollPairing': [(of) => of.pairing],
    'bots.telegram.cancelPairing': [(of) => of.pairing],
    'bots.telegram.clearWebhookAndConnect': [(of) => of.pairing],
    'bots.telegram.connectToken': [(of) => ({ ...of.agent, token: 't' })],
    'bots.telegram.claimState': [(of) => of.tg],
    'bots.telegram.checkPrivacy': [(of) => of.tg],
    'bots.telegram.retry': [(of) => of.tg],
    'bots.telegram.disconnect': [
      (of) => ({ ...of.agent, ...of.tg }),
      (of) => ({ ...own, ...of.tg })
    ],
    'bots.telegram.exportDiagnostics': [(of) => of.tg],
    'bots.lark.startQr': [(of) => ({ ...of.agent, region: 'lark' })],
    'bots.lark.pollQr': [(of) => of.qr],
    'bots.lark.cancelQr': [(of) => of.qr],
    'bots.lark.connectManual': [(of) => ({ ...of.agent, ...manual })],
    'bots.lark.completePairing': [(of) => of.lark],
    'bots.lark.checkApproval': [(of) => of.lark],
    'bots.lark.hearsApps': [(of) => of.lark],
    'bots.lark.disconnect': [
      (of) => ({ ...of.agent, ...of.lark }),
      (of) => ({ ...own, ...of.lark })
    ],
    'bots.lark.exportDiagnostics': [(of) => of.lark],
    'bots.teams.state': [(of) => of.agent],
    'bots.teams.offered': [],
    'bots.teams.setUp': [(of) => of.agent],
    'bots.teams.redeem': [(of) => ({ ...of.agent, result: 'r'.repeat(43) })],
    'bots.teams.cancel': [(of) => of.agent],
    'bots.teams.wait': [(of) => ({ ...of.agent, tripId: crypto.randomUUID() })],
    'bots.teams.disconnect': [
      (of) => ({ ...of.agent, ...of.teams }),
      (of) => ({ ...own, ...of.teams })
    ],
    'bots.teams.file': [(of) => ({ ...of.agent, ...of.teams }), (of) => ({ ...own, ...of.teams })],
    'bots.teams.name': [(of) => ({ ...of.agent, ...of.teams }), (of) => ({ ...own, ...of.teams })],
    'bots.teams.people': [
      (of) => ({ ...of.agent, ...of.teams, query: '' }),
      (of) => ({ ...own, ...of.teams, query: '' })
    ]
  }
  const open = Object.entries(DECLARED_RPC_CALLERS).flatMap(([name, { teammate }]) =>
    /^bots\.(?:(?:telegram|lark|teams)\.|connection\.set$)/.test(name) &&
    typeof teammate === 'object' &&
    teammate.class !== 'filtered'
      ? [name]
      : []
  )
  expect(Object.keys(calls).sort()).toEqual(open.sort())
  const [shared, other] = [await ids(LINKED), await ids(OTHER)]
  for (const [method, variants] of Object.entries(calls)) {
    for (const params of variants) {
      expect([method, await refusalOf(method, params(other))]).toEqual([method, 'refused'])
      expect([method, await refusalOf(method, params(shared))]).toEqual([method, null])
    }
  }
})

const GUILD = '123456789012345678'
const PLACED: Bot = {
  ...LINKED,
  github: { removedInstallationIds: ['9'] },
  members: [
    { id: 'U1', name: 'Sam', source: 'slack', workspaceId: 'T1' },
    { id: 'l1', name: 'Lin', source: 'linear', workspaceId: 'L1' },
    { id: 'g7', name: 'Git', source: 'github', workspaceId: '7' },
    { id: 'g8', name: 'Hub', source: 'github', workspaceId: '8' },
    { id: 'd1', name: 'Dis', source: 'discord', workspaceId: GUILD }
  ]
}
const without = (...ids: string[]) => PLACED.members.filter((member) => !ids.includes(member.id))

/** A teammate's changes sent at once, applied one after the other as the host saves them. */
async function savedAfter(...changes: Record<string, unknown>[]): Promise<Bot> {
  let saved = PLACED
  hasBots(PLACED, OTHER)
  // The list arrives while the call waits for it.
  let installed: string[] = []
  const firstAnswer = async () => {
    installed = ['7', '8', '9', '10']
  }
  runtime.parts.bots.connectorGitHubInstallations = fake({ ids: () => installed, firstAnswer })
  vi.spyOn(runtime.parts.bots.records, 'update').mockImplementation(async (_id, edit) => {
    const change = typeof edit === 'function' ? edit(saved) : edit
    saved = change ? applyBotUpdates(saved, change) : saved
    return saved
  })
  await Promise.all(
    changes.map((change) => call(TEAMMATE, 'bots.connection.set', { botId: PLACED.id, ...change }))
  )
  return saved
}
const off = (source: string, id: string) => ({ source, id, on: false })
const github = (...ids: string[]) => ({ github: { removedInstallationIds: ids } })

it('changes only the one place a teammate names, and its people', async () => {
  const cases: [Record<string, unknown>, Partial<Bot>][] = [
    [off('linear', 'L1'), { linear: null, linearWorkspaces: [], members: without('l1') }],
    [off('discord', GUILD), { discordServers: [], members: without('d1') }],
    [off('github', '7'), { ...github('9', '7'), members: without('g7') }],
    [{ source: 'github', id: '9', on: true }, github()],
    // Places it isn't in.
    [off('linear', 'L2'), {}],
    [off('github', '404'), {}]
  ]
  for (const [change, changed] of cases) {
    expect(await savedAfter(change)).toEqual({ ...PLACED, ...changed })
  }
  await expect(savedAfter({ source: 'linear', id: 'L2', on: true })).rejects.toThrow()
})

it('keeps both GitHub orgs off when two people take off different ones at once', async () => {
  const saved = await savedAfter(off('github', '7'), off('github', '8'))
  expect(saved).toEqual({ ...PLACED, ...github('9', '7', '8'), members: without('g7', 'g8') })
})

it('takes GitHub off the agent with its last org, as for the owner, and only the owner brings it back', async () => {
  const last = [off('github', '7'), off('github', '8'), off('github', '10')]
  const gone = { ...PLACED, github: null, members: without('g7', 'g8') }
  expect(await savedAfter(...last)).toEqual(gone)
  expect(await savedAfter(...last, { source: 'github', id: '8', on: true })).toEqual(gone)
})

it('never answers a GitHub change as saved while the host has no list of orgs', async () => {
  const update = vi.spyOn(runtime.parts.bots.records, 'update')
  runtime.parts.bots.connectorGitHubInstallations = fake({ ids: () => [], firstAnswer: vi.fn() })
  await expect(
    call(TEAMMATE, 'bots.connection.set', { botId: AGENT.id, ...off('github', '7') })
  ).rejects.toThrow('Something went wrong. Try again.')
  expect(update).not.toHaveBeenCalled()
})

it('never lets a teammate overwrite unreadable credentials, which every agent shares', async () => {
  const recoverWith = vi.fn()
  const failed = { status: 'failed', reason: 'credentials_unreadable' }
  const lifecycle = { ensureStarted: async () => failed, recoverWith, credentialFilePath: () => '' }
  Reflect.set(runtime.parts.bots, 'telegramHostLifecycle', lifecycle)
  Reflect.set(runtime.parts.bots, 'larkHostLifecycle', lifecycle)
  hasBots(LINKED)
  const refused = { ok: false, error: 'credentials_unreadable' }
  expect(await call(TEAMMATE, 'bots.telegram.startPairing', { botId: LINKED.id })).toEqual(refused)
  expect(await call(TEAMMATE, 'bots.lark.startQr', { botId: LINKED.id, region: 'lark' })).toEqual(
    refused
  )
  runtime.parts.bots.chatAppHostLifecycle = fake(lifecycle)
  onTestFinished(() => void (runtime.parts.bots.chatAppHostLifecycle = null))
  const login = { pluginKey: 'acme.my-app', app: 'my-app', login: { token: 't' } }
  const replace = { botId: LINKED.id, ...login, replaceUnreadable: true }
  expect(await call(TEAMMATE, 'bots.plugin.connect', replace)).toEqual(refused)
  expect(recoverWith).not.toHaveBeenCalled()
})

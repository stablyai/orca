// A teammate's Connectors tab lists what the owner's lists: the rows come from the agent as
// `bots.list` gives it and from its tools and Composio sign-ins, each read through the real dispatcher.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi, onTestFinished } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import type { BotTools, BotToolProblem } from '../../../shared/bot-tools'
import type { ComposioConnection } from '../../../shared/composio/composio-apps'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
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
import { ownerWindowProbe } from './owner-window-probe.test-support'
import { withInMemorySessions } from '../../runtime/construction/test-context/in-memory-session-store-fixture'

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
const TEAMMATE = botShareCallerScopeOf(device, [BOTS_SHARE_WORKSPACES_CAPABILITY])

let runtime: OrcaRuntimeService
let dispatcher: RpcDispatcher

/** A partial fake: only the fields the code under test reads. */
function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fake carries only the fields the code under test reads.
  return value as T
}

beforeEach(() => {
  runtime = new OrcaRuntimeService(
    fake(withInMemorySessions({ getBots: () => [AGENT], getSettings: () => ({}) }))
  )
  vi.spyOn(runtime.bots, 'list').mockReturnValue([AGENT])
  const composio = composioBotsOf(runtime)
  vi.spyOn(composio, 'connections').mockResolvedValue({
    connections: SIGN_INS,
    pending: [{ app: 'jira', url: 'https://connect.composio.dev/secret', startedAt: 1 }]
  })
  vi.spyOn(composio, 'status').mockResolvedValue({ key: 'ok', limit: null, added: true })
  dispatcher = new RpcDispatcher({ runtime, methods: ALL_RPC_METHODS })
})

afterEach(() => {
  vi.useRealTimers()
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

it('refuses a teammate’s bots.update changes to Who can ask removals, mirrors, or connector bindings', async () => {
  const updateSpy = vi.spyOn(runtime.bots, 'update')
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
        homeSessionId: 'mate-home'
      }
    ]
  }
  vi.spyOn(runtime.bots, 'list').mockReturnValue([shared])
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

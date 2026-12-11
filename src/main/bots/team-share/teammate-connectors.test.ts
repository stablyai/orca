// A teammate's Connectors tab lists what the owner's lists: the rows come from the agent as
// `bots.list` gives it and from its tools and Composio sign-ins, each read through the real dispatcher.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { Bot } from '../../../shared/bot-types'
import type {
  BotOwnTool,
  BotToolDetails,
  BotTools,
  BotToolProblem,
  BotToolServer
} from '../../../shared/bot-tools'
import type { ComposioConnection } from '../../../shared/composio/composio-apps'
import { botConnectorEntries } from '../../../shared/bots/bot-connector-entries'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { ALL_RPC_METHODS } from '../../runtime/rpc/methods/rpc-method-registry'
import { composioBotsOf, instanceOf } from '../../runtime/rpc/methods/bots-composio'
import { botShareCallerScopeOf } from '../../runtime/rpc/server/pairing/device-principal'
import type { BotShareDevice } from '../../runtime/rpc/server/pairing/bot-share-device-store'
import type * as BotToolsHost from '../bot-tools-host'
import type * as BotToolsFile from '../bot-tools-file'
import type * as BotToolDetailsModule from '../bot-tool-details'
import type * as BotToolOwnedSignIn from '../tool-oauth/bot-tool-owned-sign-in'
import type * as OrcaChatCard from '../../runtime/orca-chat-card'
import * as setupHomes from '../../composio/composio-setup-homes'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { botShareMethodNames } from '../../runtime/rpc/methods/rpc-method-share'
import { teammateMethodClass } from './teammate-rules'
import { makeTestBot } from '../bot.test-fixture'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import {
  SETUP_HOME_NOT_YOURS,
  SETUP_HOME_UNKNOWN,
  composioSetupChatDeps,
  setupHomeOf
} from '../../runtime/rpc/methods/bots-setup-home'
import { installGoogleConnect } from '../../google/google-connect-slot'
import type { GoogleConnect } from '../../google/google-connect'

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
const toolMocks = vi.hoisted(() => ({
  readBotToolDetails: vi.fn<(...args: unknown[]) => Promise<BotToolDetails>>(),
  updateBotTool: vi.fn<(...args: unknown[]) => Promise<BotToolServer>>(),
  addSortedBotTool: vi.fn<(...args: unknown[]) => Promise<BotOwnTool>>(),
  appendOrcaChatCard: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true)
}))
vi.mock('../bot-tools-host', async (importOriginal) => ({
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
  botToolProblems: vi.fn(async (): Promise<Record<string, BotToolProblem>> => ({})),
  updateBotTool: (...args: unknown[]) => toolMocks.updateBotTool(...args)
}))
vi.mock('../bot-tools-file', async (importOriginal) => ({
  ...(await importOriginal<typeof BotToolsFile>()),
  readBotToolServers: vi.fn(async () => [])
}))
vi.mock('../bot-tool-details', async (importOriginal) => ({
  ...(await importOriginal<typeof BotToolDetailsModule>()),
  readBotToolDetails: (...args: unknown[]) => toolMocks.readBotToolDetails(...args)
}))
vi.mock('../tool-oauth/bot-tool-owned-sign-in', async (importOriginal) => ({
  ...(await importOriginal<typeof BotToolOwnedSignIn>()),
  addSortedBotTool: (...args: unknown[]) => toolMocks.addSortedBotTool(...args)
}))
vi.mock('../../runtime/orca-chat-card', async (importOriginal) => ({
  ...(await importOriginal<typeof OrcaChatCard>()),
  appendOrcaChatCard: (...args: unknown[]) => toolMocks.appendOrcaChatCard(...args)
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
const CHATS_ONLY = botShareCallerScopeOf(device, [])
const OWNER: RpcCallerScope = { kind: 'owner' }

let runtime: OrcaRuntimeService
let dispatcher: RpcDispatcher

/** A partial fake: only the fields the code under test reads. */
function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fake carries only the fields the code under test reads.
  return value as T
}

beforeEach(() => {
  runtime = new OrcaRuntimeService(fake({ getBots: () => [AGENT], getSettings: () => ({}) }))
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
  vi.restoreAllMocks()
})

async function call(scope: RpcCallerScope, method: string, params: unknown): Promise<unknown> {
  const response = await dispatcher.dispatch(
    { id: 'r', authToken: '', method, params },
    {
      callerScope: scope,
      pairedDeviceId: 'share-device',
      clientKind: 'runtime',
      caller: { kind: 'paired-device', deviceId: 'share-device' }
    }
  )
  if (!response.ok) {
    throw new Error(`${method}: ${response.error.message}`)
  }
  return response.result
}

const Listed = z.object({ bots: z.array(z.unknown()).min(1) })
const ToolsAnswer = z.object({ own: z.array(z.unknown()) })
const ProblemsAnswer = z.object({ problems: z.record(z.string(), z.unknown()) })
const SignInsAnswer = z.object({ connections: z.array(z.unknown()) })

/** The Connectors rows as a window on `scope` builds them; the cloud-read services answer alike. */
async function connectorsSeenBy(scope: RpcCallerScope) {
  // The owner's window lists the host's own record.
  const bot =
    scope === OWNER ? AGENT : fake<Bot>(Listed.parse(await call(scope, 'bots.list', {})).bots[0])
  const botId = { botId: AGENT.id }
  const own = fake<BotOwnTool[]>(ToolsAnswer.parse(await call(scope, 'bots.tools.list', botId)).own)
  const problems = fake<Record<string, BotToolProblem>>(
    ProblemsAnswer.parse(await call(scope, 'bots.tools.problems', botId)).problems
  )
  const signIns = fake<ComposioConnection[]>(
    SignInsAnswer.parse(await call(scope, 'bots.composio.connections', botId)).connections
  )
  const rows = botConnectorEntries(bot, {
    slack: (teamId) => ({ workspace: `Slack ${teamId}`, needsOwner: false, updateNeeded: false }),
    linearNeedsOwner: () => false,
    github: {
      installations: [
        { installationId: '7', accountLogin: 'acme', repositories: null },
        { installationId: '9', accountLogin: 'removed-org', repositories: null }
      ],
      needsOwner: false
    },
    google: { emails: ['owner@acme.dev'] },
    composio: { key: 'ok', added: true, unread: false, connections: signIns },
    tools: { own, problems },
    words: {
      webhooks: 'Webhooks',
      viaComposio: 'via Composio',
      composioApps: 'Apps',
      titleSeparator: ' · '
    }
  })
  return rows.map(({ kind, key, title, needsOwner }) => ({ kind, key, title, needsOwner }))
}

it('lists the host’s connectors and their status for a teammate as for the owner', async () => {
  const owners = await connectorsSeenBy(OWNER)
  expect(owners.map((row) => row.key)).toEqual([
    'slack:T1',
    'slack:T2',
    'linear:L1',
    'github:7',
    'google',
    'webhooks',
    'composio:c1',
    'app:vercel'
  ])
  // Reading them sends the owner's window, desktop and phones nothing.
  const probe = ownerWindowProbe(runtime, fake({}), 'folder:home-shared')
  try {
    expect(await connectorsSeenBy(TEAMMATE)).toEqual(owners)
    expect(await connectorsSeenBy(CHATS_ONLY)).toEqual(owners)
    // The held-mail set is sent whole to any newly attached window (the probe's), as ownerUntouchedBy allows.
    expect(probe.relays.filter((relay) => relay.name !== 'sleepingMailChanged')).toEqual([])
  } finally {
    probe.close()
  }
})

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

it('redacts URL icons on bots.tools.details, update, and add for teammates while keeping them for the owner', async () => {
  const privateIconUrl = 'https://private.example.com/icon.png?token=secret-icon'
  toolMocks.readBotToolDetails.mockResolvedValueOnce({
    version: 'v1',
    server: {
      name: 'private-app',
      icon: privateIconUrl,
      url: 'https://mcp.example.com/private',
      transport: 'http',
      headers: []
    }
  })
  toolMocks.readBotToolDetails.mockResolvedValueOnce({
    version: 'v1',
    server: {
      name: 'private-app',
      icon: privateIconUrl,
      url: 'https://mcp.example.com/private',
      transport: 'http',
      headers: []
    }
  })
  toolMocks.readBotToolDetails.mockResolvedValueOnce({
    version: 'v1',
    server: {
      name: 'cal',
      icon: 'calendar',
      url: 'https://mcp.example.com/cal',
      transport: 'http',
      headers: []
    }
  })

  const teammateDetails = await call(TEAMMATE, 'bots.tools.details', {
    botId: AGENT.id,
    name: 'private-app'
  })
  expect(JSON.stringify(teammateDetails)).not.toContain('secret-icon')
  expect(teammateDetails).toEqual({
    version: 'v1',
    server: {
      name: 'private-app',
      url: 'https://mcp.example.com/private',
      transport: 'http',
      headers: []
    }
  })

  const ownerDetails = await call(OWNER, 'bots.tools.details', {
    botId: AGENT.id,
    name: 'private-app'
  })
  expect(ownerDetails).toMatchObject({ server: { name: 'private-app', icon: privateIconUrl } })

  const teammateNamedDetails = await call(TEAMMATE, 'bots.tools.details', {
    botId: AGENT.id,
    name: 'cal'
  })
  expect(teammateNamedDetails).toMatchObject({ server: { name: 'cal', icon: 'calendar' } })

  const updateParams = {
    botId: AGENT.id,
    name: 'private-app',
    version: 'a'.repeat(64),
    config: {
      name: 'private-app',
      url: 'https://mcp.example.com/private',
      transport: 'http' as const,
      headers: []
    }
  }
  toolMocks.updateBotTool.mockResolvedValueOnce({
    name: 'private-app',
    url: 'https://mcp.example.com/private',
    transport: 'http',
    icon: privateIconUrl
  })
  toolMocks.updateBotTool.mockResolvedValueOnce({
    name: 'private-app',
    url: 'https://mcp.example.com/private',
    transport: 'http',
    icon: privateIconUrl
  })
  toolMocks.updateBotTool.mockResolvedValueOnce({
    name: 'cal',
    url: 'https://mcp.example.com/cal',
    transport: 'http',
    icon: 'calendar'
  })

  const teammateUpdated = await call(TEAMMATE, 'bots.tools.update', updateParams)
  expect(JSON.stringify(teammateUpdated)).not.toContain('secret-icon')
  expect(teammateUpdated).toEqual({
    tool: { name: 'private-app', detail: '', remote: true, signIn: undefined }
  })

  const ownerUpdated = await call(OWNER, 'bots.tools.update', updateParams)
  expect(ownerUpdated).toMatchObject({
    tool: { name: 'private-app', detail: 'https://mcp.example.com/private', icon: privateIconUrl }
  })

  const teammateNamedUpdated = await call(TEAMMATE, 'bots.tools.update', {
    ...updateParams,
    name: 'cal'
  })
  expect(teammateNamedUpdated).toEqual({
    tool: { name: 'cal', detail: '', remote: true, icon: 'calendar', signIn: undefined }
  })

  const addParams = {
    botId: AGENT.id,
    source: 'https://mcp.example.com/private',
    name: 'private-app',
    icon: privateIconUrl
  }
  toolMocks.addSortedBotTool.mockResolvedValueOnce({
    name: 'private-app',
    detail: 'https://mcp.example.com/private',
    remote: true,
    icon: privateIconUrl
  })
  toolMocks.addSortedBotTool.mockResolvedValueOnce({
    name: 'private-app',
    detail: 'https://mcp.example.com/private',
    remote: true,
    icon: privateIconUrl
  })
  toolMocks.addSortedBotTool.mockResolvedValueOnce({
    name: 'cal',
    detail: 'https://mcp.example.com/cal',
    remote: true,
    icon: 'calendar'
  })

  const teammateAdded = await call(TEAMMATE, 'bots.tools.add', addParams)
  expect(JSON.stringify(teammateAdded)).not.toContain('secret-icon')
  expect(teammateAdded).toEqual({
    tool: { name: 'private-app', detail: '', remote: true, signIn: undefined }
  })

  const ownerAdded = await call(OWNER, 'bots.tools.add', addParams)
  expect(ownerAdded).toMatchObject({
    tool: { name: 'private-app', detail: 'https://mcp.example.com/private', icon: privateIconUrl }
  })

  const teammateNamedAdded = await call(TEAMMATE, 'bots.tools.add', {
    botId: AGENT.id,
    source: 'https://mcp.example.com/cal',
    name: 'cal',
    icon: 'calendar'
  })
  expect(teammateNamedAdded).toEqual({
    tool: { name: 'cal', detail: '', remote: true, icon: 'calendar', signIn: undefined }
  })
})

it('omits URL icons from persisted tool-added chat cards while keeping named icons and owner responses', async () => {
  toolMocks.appendOrcaChatCard.mockClear()
  const privateIconUrl = 'https://private.example.com/icon.png?token=secret-icon'
  const callLocalOwner = async (method: string, params: unknown): Promise<unknown> => {
    const response = await dispatcher.dispatch(
      { id: 'r', authToken: '', method, params },
      { callerScope: OWNER }
    )
    if (!response.ok) {
      throw new Error(`${method}: ${response.error.message}`)
    }
    return response.result
  }

  toolMocks.addSortedBotTool.mockResolvedValueOnce({
    name: 'private-app',
    detail: 'https://mcp.example.com/private',
    remote: true,
    icon: privateIconUrl
  })
  const urlAdded = await callLocalOwner('bots.tools.add', {
    botId: AGENT.id,
    callerSessionId: 'bot-chat-session',
    source: 'https://mcp.example.com/private',
    name: 'private-app',
    icon: privateIconUrl
  })
  expect(urlAdded).toMatchObject({
    tool: {
      name: 'private-app',
      detail: 'https://mcp.example.com/private',
      remote: true,
      icon: privateIconUrl
    }
  })
  expect(toolMocks.appendOrcaChatCard).toHaveBeenCalledTimes(1)
  const [urlCardSessionId, urlCardBody] = toolMocks.appendOrcaChatCard.mock.calls[0] ?? []
  expect(urlCardSessionId).toBe('bot-chat-session')
  expect(JSON.stringify(urlCardBody)).not.toContain('secret-icon')
  expect(urlCardBody).toEqual({
    kind: 'tool-added',
    botId: AGENT.id,
    tool: {
      name: 'private-app',
      detail: 'https://mcp.example.com/private',
      remote: true
    },
    addedAt: expect.any(Number)
  })
  expect(urlCardBody).not.toHaveProperty('tool.icon')

  toolMocks.addSortedBotTool.mockResolvedValueOnce({
    name: 'cal',
    detail: 'https://mcp.example.com/cal',
    remote: true,
    icon: 'calendar'
  })
  const namedAdded = await callLocalOwner('bots.tools.add', {
    botId: AGENT.id,
    callerSessionId: 'bot-chat-session',
    source: 'https://mcp.example.com/cal',
    name: 'cal',
    icon: 'calendar'
  })
  expect(namedAdded).toMatchObject({
    tool: {
      name: 'cal',
      detail: 'https://mcp.example.com/cal',
      remote: true,
      icon: 'calendar'
    }
  })
  expect(toolMocks.appendOrcaChatCard).toHaveBeenCalledTimes(2)
  const [namedCardSessionId, namedCardBody] = toolMocks.appendOrcaChatCard.mock.calls[1] ?? []
  expect(namedCardSessionId).toBe('bot-chat-session')
  expect(namedCardBody).toEqual({
    kind: 'tool-added',
    botId: AGENT.id,
    tool: {
      name: 'cal',
      detail: 'https://mcp.example.com/cal',
      remote: true,
      icon: 'calendar'
    },
    addedAt: expect.any(Number)
  })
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

it('opens a teammate’s sign-in page on their own computer, never on the owner’s', async () => {
  const startSignIn = vi.fn(async () => ({
    flowId: 'f1',
    authorizeUrl: 'https://accounts.google.com/o'
  }))
  installGoogleConnect(fake<GoogleConnect>({ startSignIn }))
  try {
    await ownerUntouchedBy(() => call(TEAMMATE, 'google.signIn.start', {}))
    expect(startSignIn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ openBrowser: false })
    )
  } finally {
    installGoogleConnect(null)
  }
})

it('shares the agent’s own connector methods by its id alone, and none of the calls its chats make', () => {
  const connectors = /^(bots\.(composio|googleSetup|slack|tools)|google|webhooks)\./
  expect(
    botShareMethodNames()
      .filter((name) => connectors.test(name))
      .sort()
  ).toEqual([
    'bots.composio.add',
    'bots.composio.app',
    'bots.composio.apps',
    'bots.composio.cancelConnect',
    'bots.composio.connect',
    'bots.composio.connections',
    'bots.composio.declineKey',
    'bots.composio.disconnect',
    'bots.composio.eventsByHand',
    'bots.composio.eventsStatus',
    'bots.composio.remove',
    'bots.composio.setUpEvents',
    'bots.composio.startSetup',
    'bots.composio.status',
    'bots.googleSetup.answer',
    'bots.googleSetup.importHostKey',
    'bots.googleSetup.start',
    'bots.slack.adoptApp',
    'bots.slack.handOff',
    'bots.slack.members',
    'bots.slack.remove',
    'bots.slack.setPostAs',
    'bots.slack.setUpApp',
    'bots.slack.setUpAppForAccount',
    'bots.slack.state',
    'bots.tools.add',
    'bots.tools.cancelProblems',
    'bots.tools.connect',
    'bots.tools.context',
    'bots.tools.details',
    'bots.tools.finishSignIn',
    'bots.tools.list',
    'bots.tools.problems',
    'bots.tools.remove',
    'bots.tools.setHostMcpServers',
    'bots.tools.signIn.start',
    'bots.tools.signInStatus',
    'bots.tools.update',
    'google.bot.connected',
    'google.bot.set',
    'google.status',
    'webhooks.list'
  ])
  // An agent's own Google and webhook calls stay its own.
  for (const method of ['google.gmail.send', 'google.drive.read', 'webhooks.call']) {
    expect(teammateMethodClass(method)).toBe('refused')
  }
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

/** As a host restart does: the next read of the setup Homes is from their file. */
async function restartHost(): Promise<void> {
  fake<{ restartSetupHomes: () => void }>(setupHomes).restartSetupHomes()
  await setupHomes.composioSetupHomes().load()
}

it('lands a teammate’s Composio setup in their own Home Chat after a restart, and the owner’s in his', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'composio-setup-homes-'))
  homesFile.path = join(dir, 'homes.json')
  await restartHost()
  try {
    vi.spyOn(instanceOf(runtime).setup, 'start').mockResolvedValue(undefined)
    vi.spyOn(instanceOf(runtime).setup, 'keyDeclined').mockResolvedValue(undefined)
    const start = { botId: AGENT.id, from: 'tools' }
    await ownerUntouchedBy(() => call(TEAMMATE, 'bots.composio.startSetup', start))
    await restartHost()
    expect(setupHomeOf('composio', AGENT.id)).toEqual({ accountId: 'acct-mate' })
    // Its cards are in the teammate's Home: the owner's answer can't move them to his.
    await expect(call(OWNER, 'bots.composio.declineKey', { botId: AGENT.id })).rejects.toThrow(
      SETUP_HOME_NOT_YOURS
    )
    await call(OWNER, 'bots.composio.startSetup', start)
    await restartHost()
    expect(setupHomeOf('composio', AGENT.id)).toBe('owner')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('posts a Composio setup nowhere when whose it is isn’t known, never in the owner’s chat', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'composio-setup-homes-'))
  // A host from before setup Homes were kept: nothing is known.
  homesFile.path = join(dir, 'homes.json')
  await restartHost()
  try {
    const chat = composioSetupChatDeps(runtime)
    expect(chat.chatOf(AGENT.id)).toBeUndefined()
    await expect(chat.tellBot(AGENT.id, 'Composio key added')).rejects.toThrow(SETUP_HOME_UNKNOWN)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('answers a teammate’s agent update with their own copy, never the share list', async () => {
  const saved: Bot = {
    ...AGENT,
    chatSessionId: 'owners-home',
    shares: [
      { kind: 'invite', shareId: 'share-bo', email: 'bo@example.com', addedAt: 1 },
      {
        kind: 'account',
        shareId: 'share-mate',
        accountId: 'acct-mate',
        name: 'Mate',
        email: 'mate@example.com',
        addedAt: 1,
        acceptedAt: 2,
        homeSessionId: 'mates-home'
      }
    ]
  }
  vi.spyOn(runtime.bots, 'update').mockResolvedValue(saved)
  const answer = z
    .object({ bot: z.looseObject({ chatSessionId: z.string() }) })
    .parse(await call(TEAMMATE, 'bots.update', { botId: AGENT.id, updates: { name: 'Renamed' } }))
  expect(JSON.stringify(answer)).not.toContain('bo@example.com')
  expect(answer.bot).not.toHaveProperty('shares')
  expect(answer.bot.chatSessionId).toBe('mates-home')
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
    { telegramMirror: true },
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

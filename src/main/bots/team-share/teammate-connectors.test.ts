// A teammate's Connectors tab lists what the owner's lists: the rows come from the agent as
// `bots.list` gives it and from its tools and Composio sign-ins, each read through the real dispatcher.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { Bot } from '../../../shared/bot-types'
import type { BotOwnTool, BotTools, BotToolProblem } from '../../../shared/bot-tools'
import type { ComposioConnection } from '../../../shared/composio/composio-apps'
import { botConnectorEntries } from '../../../shared/bots/bot-connector-entries'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { ALL_RPC_METHODS } from '../../runtime/rpc/methods/rpc-method-registry'
import { composioBotsOf } from '../../runtime/rpc/methods/bots-composio'
import { botShareCallerScopeOf } from '../../runtime/rpc/server/pairing/device-principal'
import type { BotShareDevice } from '../../runtime/rpc/server/pairing/bot-share-device-store'
import type * as BotToolsHost from '../bot-tools-host'
import type * as BotToolsFile from '../bot-tools-file'
import { makeTestBot } from '../bot.test-fixture'
import { ownerWindowProbe } from './owner-window-probe.test-support'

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
  botToolProblems: vi.fn(async (): Promise<Record<string, BotToolProblem>> => ({}))
}))
vi.mock('../bot-tools-file', async (importOriginal) => ({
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
    { callerScope: scope, pairedDeviceId: 'share-device', clientKind: 'runtime' }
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

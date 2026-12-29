import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TeamRole } from '#shared/bots/sharing/bot-share-role'
import type { BotShare } from '#shared/bots/sharing/bot-team-shares'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import { BotShareRoles } from '../../../../../bots/team-share/bot-share-roles'
import { LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import { defineMethod } from '../../../core'
import { RpcDispatcher } from '../../../dispatcher'
import { memberTurnRefusal } from './member-turn'
import { createOrchestrationRpcHarness } from '../../orchestration/rpc-test-harness'
import {
  journals,
  message,
  RANGER_CHAT,
  RANGER_THREAD,
  setupBotMail
} from '../../orchestration/messaging/bot-recipient.test-fixture'

vi.mock('../../../../../bots/chats/bot-session-tabs', async (original) => ({
  ...(await original<object>()),
  ...(await import('../../orchestration/messaging/bot-recipient.test-fixture')).botSessionTabsMock
}))
vi.mock('../../../../../bots/chats/bot-chat-session', async (original) => ({
  ...(await original<object>()),
  ...(await import('../../orchestration/messaging/bot-recipient.test-fixture')).botChatSessionMock
}))

const h = createOrchestrationRpcHarness()
const share = (id: string, name: string): BotShare => ({
  kind: 'account',
  shareId: `share-${id}`,
  accountId: id,
  name,
  email: `${id}@example.invalid`,
  addedAt: 1,
  acceptedAt: 2
})
const typed = (accountId?: string) =>
  accountId
    ? { typedBy: { by: 'device', deviceId: `d-${accountId}`, accountId, own: false } }
    : { typedBy: { by: 'host' } }
const slack = (userId: string, viaAccount?: string) => ({
  origin: 'connector',
  asker: {
    source: 'slack',
    userId,
    role: 'member',
    place: { kind: 'public_channel', id: 'C1' },
    ...(viaAccount ? { viaAccount } : {})
  }
})
const leasChat = [
  {
    kind: 'person' as const,
    source: 'orca' as const,
    userId: 'lea',
    name: 'Lea',
    workspaceId: null,
    role: 'member' as const
  }
]

let folder = ''
let run: (method: string, sessionId?: string) => Promise<string>
let refusedAutomation: (method: string, sessionId: string, params: object) => Promise<boolean>
let saved: object
let saveTeam: (roles: Record<string, TeamRole>) => Promise<void>
let shares: BotShare[]

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'orca-member-turn-'))
  const { db, runtime } = setupBotMail(h)
  shares = [
    { ...share('lea', 'Lea'), shareId: 'team-t1-lea' },
    share('ben', 'Ben'),
    share('ana', 'Ana')
  ]
  const list = () => [makeTestBot({ id: 'ranger', name: 'Scout', shares })]
  vi.spyOn(runtime.parts.bots.records, 'list').mockImplementation(list)
  const roles = new BotShareRoles({
    file: () => join(folder, 'roles.json'),
    bots: list,
    changed: () => {}
  })
  Object.assign(runtime.parts.bots.records, { shareRoles: roles })
  saveTeam = (people) =>
    roles.saveTeams(
      new Map([
        [
          'ranger',
          {
            key: 't1',
            orgId: 'acme',
            teamName: 'Acme',
            ownerId: 'maya',
            readAt: Date.now(),
            people: Object.entries(people).map(([id, role]) => ({
              accountId: id,
              name: id === 'ben' ? 'Ben' : 'Lea',
              email: `${id}@example.invalid`,
              role
            }))
          }
        ]
      ])
    )
  await saveTeam({ lea: 'member', ben: 'admin' })
  db.botConversationActsFor.recordBotConversationActsFor(RANGER_CHAT, { actsFor: leasChat })
  db.botConversationActsFor.recordBotConversationActsFor(RANGER_THREAD, {
    actsFor: [{ kind: 'owner' }]
  })
  const methods = [
    'bots.memory.forget',
    'bots.madeUpLater',
    'google.disconnect',
    'bots.chats.close',
    'google.gmail.search',
    'terminal.create'
  ].map((name) =>
    defineMethod({
      name,
      permission: 'workspace',
      share: 'not-shared',
      callers: { phone: 'refused', teammate: 'refused' },
      params: null,
      handler: () => 'ran'
    })
  )
  const dispatcher = new RpcDispatcher({ runtime, methods })
  vi.spyOn(runtime, 'showAutomation').mockImplementation(() => JSON.parse(JSON.stringify(saved)))
  refusedAutomation = async (name, agentSessionId, params) =>
    (await memberTurnRefusal(runtime, { name, permission: 'workspace' }, params, {
      caller: LOCAL_CLI_RPC_CALLER,
      evidence: { agentSessionId }
    })) !== null
  run = async (method, sessionId = RANGER_THREAD) => {
    const reply = await dispatcher.dispatch(
      {
        id: 'r',
        authToken: 't',
        method,
        orchestrationCompatibilityEvidence: { agentSessionId: sessionId }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    return reply.ok ? String(reply.result) : `${reply.error.code}: ${reply.error.message}`
  }
})
afterEach(() => {
  h.cleanup()
  rmSync(folder, { recursive: true, force: true })
})

const REFUSED = expect.stringMatching(/^forbidden: Only an Admin can do this\. Ask .*Ben\.$/)

it('refuses what changes the bot in a Member’s turn, a method nobody decided on too, and nothing else', async () => {
  journals[RANGER_THREAD] = [message('m1', typed('lea'))]
  for (const method of ['bots.memory.forget', 'bots.madeUpLater', 'google.disconnect']) {
    expect(await run(method), method).toEqual(REFUSED)
  }
  for (const method of ['bots.chats.close', 'google.gmail.search', 'terminal.create']) {
    expect(await run(method), method).toBe('ran')
  }
})

it.each<[string, Record<string, unknown>[], refused: boolean, chat?: string]>([
  ['the owner', [typed()], false],
  ['an Admin', [typed('ben')], false],
  ['someone it was shared with by hand', [typed('ana')], false],
  ['someone without Orca who may ask in Slack', [slack('U_DANA')], false],
  ['a Member in Slack, by their linked login', [slack('U_LEA', 'lea')], true],
  ['an Admin with a Member who wrote while it ran', [typed('ben'), typed('lea')], true],
  [
    'several people’s queued messages sent as one',
    [{ typedBy: { by: 'device', deviceId: 'd-lea', own: false } }],
    true
  ],
  ['an Admin in a Member’s chat', [typed('ben')], false, RANGER_CHAT],
  ['the owner in a Member’s chat', [typed()], false, RANGER_CHAT]
])('reads who wrote in the turn: %s', async (_who, bodies, refused, chat = RANGER_THREAD) => {
  journals[chat] = [
    ...bodies.map((body, index) => message(`u${index}`, body)),
    {
      ...message('t1'),
      body: { kind: 'turn' as const, turnId: 'p1', state: 'running' as const, userItemId: 'u0' }
    }
  ].map((item) =>
    item.itemId === 'u1'
      ? { ...item, turnScope: { kind: 'turn' as const, turnItemId: 't1' } }
      : item
  )
  expect(await run('bots.memory.forget', chat)).toEqual(refused ? REFUSED : 'ran')
})

it('reads the role as it is when the command runs', async () => {
  journals[RANGER_THREAD] = [message('m1', typed('ben'))]
  await saveTeam({ lea: 'member', ben: 'member' })
  expect(await run('bots.memory.forget')).toMatch(/^forbidden/)
  journals[RANGER_CHAT] = [message('m2', typed('lea'))]
  shares = shares.filter((entry) => entry.shareId !== 'team-t1-lea')
  expect(await run('bots.memory.forget', RANGER_CHAT)).toMatch(/^forbidden/)
})

it('leaves a Member their own automations and the chat’s one-time waits, not anyone else’s', async () => {
  journals[RANGER_THREAD] = [message('m1', typed('lea'))]
  journals[RANGER_CHAT] = [message('m2', typed('lea'))]
  const bot = { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' }
  const once = { by: 1 }
  const creates = (chat: string, params: object) =>
    refusedAutomation('automation.create', chat, params)
  // The owner's chat is RANGER_THREAD; RANGER_CHAT is Lea's.
  expect(await creates(RANGER_CHAT, { bot })).toBe(false)
  expect(await creates(RANGER_THREAD, { bot })).toBe(true)
  expect(await creates(RANGER_THREAD, { bot, once })).toBe(false)
  expect(await creates(RANGER_CHAT, {})).toBe(true)
  const removes = (automation: object) => {
    saved = { bot, ...automation }
    return refusedAutomation('automation.delete', RANGER_THREAD, { id: 'a1' })
  }
  expect(await removes({ bot: { ...bot, home: 'lea' } })).toBe(false)
  expect(await removes({ bot: { ...bot, home: 'ben' } })).toBe(true)
  expect(await removes({})).toBe(true)
  expect(await removes({ once, bot: { ...bot, chat: { sessionId: RANGER_THREAD } } })).toBe(false)
  expect(await removes({ once })).toBe(true)
})

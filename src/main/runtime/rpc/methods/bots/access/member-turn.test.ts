import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { TeamRole } from '#shared/bots/sharing/bot-share-role'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type { BotShare } from '#shared/bots/sharing/bot-team-shares'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import { BotShareRoles } from '../../../../../bots/team-share/bot-share-roles'
import {
  type BotWriterLines,
  createBotWriterLines
} from '../../../../../bots/turns/bot-writer-line'
import { runtimeBotAutomationSessions } from '../../../../../bots/runs/bot-automation-sessions'
import {
  assertBotGroupRoomAutomationCaller,
  editedFor,
  withCallerHome
} from '../../automations/runs-in-caller-chat'
import { whomReadIsFor } from '../../../../../bots/turns/bot-read-for'
import { runtimeBotGroups } from '../../../../../bots/groups/bot-group-runtime'
import { LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import { defineMethod } from '../../../core'
import { RpcDispatcher } from '../../../dispatcher'
import { whoAsked, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { OrchestrationSessionCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { askForBotChange } from '../wishes/ask-for-bot-change'
import { memberTurnRefuses } from './member-turn'
import { AUTOMATION_METHODS } from '../../automations/automations'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createOrchestrationRpcHarness } from '../../orchestration/rpc-test-harness'
import {
  caller,
  journals,
  message,
  RANGER_CHAT,
  RANGER_THREAD,
  serveLiveChats,
  setupBotMail,
  WORKER
} from '../../orchestration/messaging/bot-recipient.test-fixture'

vi.mock('../../../../../bots/chats/bot-session-tabs', async (original) => ({
  ...(await original<object>()),
  ...(await import('../../orchestration/messaging/bot-recipient.test-fixture')).botSessionTabsMock
}))
vi.mock('../../../../../bots/hosts/bot-structured-host', async (original) => ({
  ...(await original<object>()),
  ...(await import('../../orchestration/messaging/bot-recipient.test-fixture')).botChatSessionMock
}))
vi.mock('../../../../../bots/chats/bot-chat-session', async (original) => ({
  ...(await original<object>()),
  ...(await import('../../orchestration/messaging/bot-recipient.test-fixture')).botChatSessionMock
}))

function asMessage(body: AgentJournalItemBody): AgentJournalMessageItem {
  if (body.kind !== 'message') {
    throw new Error('not a message')
  }
  return body
}

const READ_AT = 1_800_000_000_000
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
    ? { typedBy: { by: 'device', deviceId: `d-${accountId}`, accountId, own: false, share: true } }
    : { typedBy: { by: 'host' } }
const slack = (userId: string, viaAccount?: string, more: object = {}) => ({
  origin: 'connector',
  asker: {
    source: 'slack',
    userId,
    role: 'member',
    place: { kind: 'public_channel', id: 'C1' },
    ...(viaAccount ? { viaAccount } : {}),
    ...more
  }
})
/** Each app by the account its server names: the one that lets them ask, or that of a person added by hand. */
const linked = (['viaAccount', 'sharedAccount'] as const).flatMap((mark) =>
  ['slack', 'github', 'linear', 'discord', 'teams'].map((source) => ({
    how: `in ${source}, by ${mark}`,
    by: (accountId: string) => slack(`U_${accountId}`, undefined, { source, [mark]: accountId })
  }))
)
/** A chat app's message whose sender can't be read. */
const UNREAD = { origin: 'connector' }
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
let runtime: ReturnType<typeof setupBotMail>['runtime']
let run: (method: string, sessionId?: string) => Promise<string>
let withHome: (chat: string) => Promise<AutomationBotTarget>
let lines: BotWriterLines
let refusedAutomation: (method: string, sessionId: string, params: object) => Promise<boolean>
let saved: object
let saveTeam: (roles: Record<string, TeamRole>) => Promise<void>
let shares: BotShare[]

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'orca-member-turn-'))
  const mail = setupBotMail(h)
  const { db } = mail
  runtime = mail.runtime
  shares = [
    { ...share('lea', 'Lea'), shareId: 'team-t1-lea' },
    { ...share('ben', 'Ben'), shareId: 'team-t1-ben' },
    share('ana', 'Ana')
  ]
  const list = () => [makeTestBot({ id: 'ranger', name: 'Scout', shares })]
  vi.spyOn(runtime.parts.bots.records, 'list').mockImplementation(list)
  const roles = new BotShareRoles({
    file: () => join(folder, 'roles.json'),
    bots: list,
    now: () => READ_AT,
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
            readAt: READ_AT,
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
    'bots.update',
    'bots.madeUpLater',
    'google.disconnect',
    'linear.connect',
    'orcaAccount.signOut',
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
  vi.spyOn(runtime.parts.commands.automations, 'show').mockImplementation(() =>
    JSON.parse(JSON.stringify(saved))
  )
  refusedAutomation = async (name, chat, params) =>
    memberTurnRefuses(runtime, name, { callerSessionId: chat, ...params }, chat, {
      caller: LOCAL_CLI_RPC_CALLER
    })
  lines = createBotWriterLines(runtime)
  withHome = (chat) =>
    withCallerHome(runtime, chat, { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' })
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
  setStructuredAgentSessionHost(null)
  h.cleanup()
  rmSync(folder, { recursive: true, force: true })
})

const REFUSED = expect.stringMatching(/^forbidden: Only an Admin can do this\./)

it('refuses what changes the bot in a Member’s turn, a method nobody decided on too, and nothing else', async () => {
  journals[RANGER_THREAD] = [message('m1', typed('lea'))]
  for (const method of [
    'bots.memory.forget',
    'bots.madeUpLater',
    'google.disconnect',
    'linear.connect',
    'orcaAccount.signOut'
  ]) {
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
  ...['slack', 'github', 'telegram'].map((source): [string, Record<string, unknown>[], boolean] => [
    `someone Orca doesn’t know who may ask in ${source}`,
    [slack('U_DANA', undefined, { source })],
    true
  ]),
  ['someone Orca doesn’t know, whom the owner joined', [slack('U_DANA'), typed()], false],
  ...linked.flatMap(({ how, by }): [string, Record<string, unknown>[], boolean][] => [
    [`a Member ${how}`, [by('lea')], true],
    [`an Admin ${how}`, [by('ben')], false],
    [`someone it was shared with by hand ${how}`, [by('ana')], false]
  ]),
  ['somebody in a chat app whose name can’t be read', [UNREAD], true],
  ['them, whom the owner joined', [UNREAD, typed()], false],
  ['a Member with a message of theirs', [{ ...slack('U', 'lea'), carriedAskers: [null] }], true],
  ['an Admin with a message of theirs', [{ ...slack('U', 'ben'), carriedAskers: [null] }], false],
  ['an Admin with a Member who wrote while it ran', [typed('ben'), typed('lea')], false],
  [
    'several people’s queued messages sent as one',
    [{ typedBy: { by: 'device', deviceId: 'd-lea', own: false } }],
    false
  ],
  ['a continue Orca sent for a Member', [{ origin: 'restart-continuation' }], false, RANGER_CHAT],
  ['a Member’s own automation', [{ automationRun: { home: 'lea' }, memorySource: 'x' }], true],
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

it('runs a removed person’s resumed automation, but none for somebody the team no longer has', async () => {
  const homeOf = (home: string | undefined, isFor?: AutomationBotTarget['isFor']) =>
    runtimeBotAutomationSessions(runtime).homeOf(makeTestBot({ id: 'ranger', shares }), {
      botId: 'ranger',
      runsIn: 'new',
      resultsTo: 'chat',
      ...(home ? { home } : {}),
      ...(isFor ? { isFor } : {})
    })
  shares = shares.filter((entry) => entry.shareId !== 'share-ana')
  expect(homeOf('ana')).toEqual({ accountId: 'ana' })
  expect(homeOf('lea')).toEqual({ accountId: 'lea' })
  await saveTeam({ ben: 'admin' })
  expect(() => homeOf('lea')).toThrow('no longer has this bot')
  expect(() => homeOf(undefined, leasChat[0])).toThrow('no longer has this bot')
  for (const mark of ['viaAccount', 'sharedAccount']) {
    const onGitHub = { ...leasChat[0]!, source: 'github' as const, userId: '77', [mark]: 'lea' }
    expect(() => homeOf(undefined, onGitHub), mark).toThrow('no longer has this bot')
  }
  expect(homeOf('ana')).toEqual({ accountId: 'ana' })
})

it('reads nothing for a bot without a team', () => {
  vi.spyOn(runtime.parts.bots.records.shareRoles, 'teamOf').mockReturnValue(undefined)
  const caller = { caller: LOCAL_CLI_RPC_CALLER }
  expect(memberTurnRefuses(runtime, 'bots.update', {}, RANGER_THREAD, caller)).toBe(false)
})

async function askForChange() {
  const change = { file: 'soul', old: '', next: 'x', title: 'x', why: 'x' } as const
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the verified session is read.
  const orchestrationCaller = { sessionId: RANGER_THREAD } as OrchestrationSessionCaller
  return askForBotChange(change, { runtime, orchestrationCaller })
}

const FROM_A_BOT = { from: { agent: 'claude', orchestration: { message: 'other' } } }

it.each<[string, Record<string, unknown>[], asked: string[] | null]>([
  ['the owner', [typed()], null],
  ['an Admin', [typed('ben')], null],
  ['someone it was shared with by hand', [typed('ana')], null],
  ['the owner with an Admin who joined', [typed(), typed('ben')], null],
  ['a Member', [typed('lea')], ['Lea']],
  ['the owner with a Member who joined', [typed(), typed('lea')], ['Lea']],
  ['an Admin with a Member who joined', [typed('ben'), typed('lea')], ['Lea']],
  ...linked.flatMap(({ how, by }): [string, Record<string, unknown>[], string[] | null][] => [
    [`a Member ${how}`, [by('lea')], []],
    [`an Admin ${how}`, [by('ben')], null]
  ]),
  ['someone without Orca who may ask in Slack', [slack('U_DANA')], []],
  ['a report or another bot’s mail', [FROM_A_BOT], []],
  ['a report with the owner who joined', [FROM_A_BOT, typed()], []],
  ['a report with a Member who joined', [FROM_A_BOT, typed('lea')], ['Lea']],
  ['the owner with a run of their automation', [typed(), { automationRun: {} }], []]
])(
  'needs a yes for a change unless everybody who wrote may make it: %s',
  async (_who, bodies, asked) => {
    journals[RANGER_THREAD] = [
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
    const wishes: { askedBy: string | null; people: BotRequestAsker[] }[] = []
    const make = async (wish: (typeof wishes)[number]) => {
      wishes.push(wish)
      return { id: 'w1', again: false }
    }
    Object.assign(runtime.parts.bots, { botWishes: { make } })
    expect(await askForChange()).toMatchObject({ kind: asked ? 'asked' : 'allowed' })
    if (asked) {
      const wish = wishes[0]!
      expect(wish.askedBy).toBe(asked[0] ?? null)
      // Whoever is told the answer: without their mark, nobody who asked would count as asking.
      expect(whoAsked(wish.people).flatMap((one) => ('name' in one ? [one.name] : []))).toEqual(
        expect.arrayContaining(asked)
      )
    }
  }
)

it.each(['before', 'while it is read', 'while it is read, and the next one runs'])(
  'takes nobody’s word for a command whose turn ends %s',
  async (ends) => {
    const turn = (turnId: string, state: 'running' | 'completed') => ({
      ...message(turnId),
      body: { kind: 'turn' as const, turnId, state, userItemId: `of-${turnId}` }
    })
    const ended = [message('of-t1', typed()), turn('t1', 'completed')]
    const next = [message('of-t2', typed()), turn('t2', 'running')]
    journals[RANGER_THREAD] = ends === 'before' ? ended : [ended[0]!, turn('t1', 'running')]
    const wishes: { askedBy: string | null; people: BotRequestAsker[] }[] = []
    const make = async (wish: (typeof wishes)[number]) => {
      wishes.push(wish)
      return { id: 'w1', again: false }
    }
    Object.assign(runtime.parts.bots, { botWishes: { make } })
    const asked = askForChange()
    queueMicrotask(() =>
      queueMicrotask(() => {
        journals[RANGER_THREAD] = ends.endsWith('runs') ? [...ended, ...next] : ended
      })
    )
    expect(await asked).toMatchObject({ kind: 'asked' })
    expect(wishes[0]).toMatchObject({ askedBy: null, people: [{ kind: 'unknown' }] })
  }
)

it.each<[string, Record<string, unknown>]>([
  ['the owner', typed()],
  ['somebody it was shared with by hand', typed('ana')],
  ['somebody in Slack without an account', slack('U_DANA')],
  ...linked.map(({ how, by }): [string, Record<string, unknown>] => [`somebody ${how}`, by('ana')]),
  ['somebody whose name can’t be read', UNREAD],
  ['another bot', { from: { agent: 'claude', orchestration: { message: 'other' } } }],
  ['an automation', { automationRun: {}, memorySource: 'x' }]
])('changes nothing for a bot without a team: %s', async (_who, body) => {
  vi.spyOn(runtime.parts.bots.records.shareRoles, 'teamOf').mockReturnValue(undefined)
  const item = message('m1', body)
  expect(await lines.line(RANGER_THREAD, asMessage(item.body), false)).toBeNull()
  journals[RANGER_THREAD] = [item]
  expect(await askForChange()).toEqual({ kind: 'allowed' })
  expect(await run('bots.memory.forget')).toBe('ran')
  const bot = { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' }
  expect(await withHome(RANGER_THREAD)).toEqual(bot)
})

it('reads the role as it is when the command runs', async () => {
  journals[RANGER_THREAD] = [message('m1', typed('ben'))]
  await saveTeam({ lea: 'member', ben: 'member' })
  expect(await run('bots.memory.forget')).toMatch(/^forbidden/)
  await saveTeam({ lea: 'member', ben: 'admin' })
  expect(await run('bots.memory.forget')).toBe('ran')
})

it('lets nobody who lost the bot change it from a chat that still runs', async () => {
  const bot = { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' }
  saved = { bot: { ...bot, home: 'ben' } }
  journals[RANGER_THREAD] = [message('m1', typed('ben'))]
  const refused = async () => [
    (await run('bots.memory.forget')) !== 'ran',
    await refusedAutomation('automation.create', RANGER_THREAD, { bot }),
    await refusedAutomation('automation.delete', RANGER_THREAD, { id: 'a1' })
  ]
  expect(await refused()).toEqual([false, false, false])
  await saveTeam({ lea: 'member' })
  expect(await refused()).toEqual([true, true, true])
  await saveTeam({ lea: 'member', ben: 'admin' })
  shares = []
  expect(await refused()).toEqual([true, true, true])
  journals[RANGER_THREAD]!.push(message('m2', { origin: 'restart-continuation' }))
  // An automation made as Orca goes on for them is no owner's.
  expect((await withHome(RANGER_THREAD)).home).toBe('ben')
  journals[RANGER_THREAD]!.pop()
  const line = await lines.line(RANGER_THREAD, asMessage(message('m2', typed('ben')).body), false)
  expect(line?.text).toContain('may use you but not change you')
})

it('lets nobody from the team change the bot while the saved teams can’t be read', async () => {
  writeFileSync(join(folder, 'broken.json'), '{')
  const { records } = runtime.parts.bots
  const shareRoles = new BotShareRoles({
    file: () => join(folder, 'broken.json'),
    bots: () => records.list(),
    changed: () => {}
  })
  Object.assign(records, { shareRoles })
  journals[RANGER_THREAD] = [message('m1', typed('lea'))]
  expect(await run('bots.memory.forget')).toMatch(/^forbidden/)
  journals[RANGER_THREAD]!.push(message('m2', { origin: 'restart-continuation' }))
  expect((await withHome(RANGER_THREAD)).home).toBe('lea')
  journals[RANGER_THREAD] = [message('m1', typed('ana'))]
  expect(await run('bots.memory.forget')).toBe('ran')
})

it('saves a Member’s automation as theirs in anyone’s chat, and leaves them only their own', async () => {
  journals[RANGER_THREAD] = [message('m1', typed('lea'))]
  const bot = { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' }
  // RANGER_THREAD is the owner's chat.
  expect(await withHome(RANGER_THREAD)).toEqual({ ...bot, home: 'lea' })
  expect(await refusedAutomation('automation.create', RANGER_THREAD, { bot })).toBe(false)
  expect(await refusedAutomation('automation.create', RANGER_THREAD, {})).toBe(true)
  const precheck = { command: 'true', timeoutSeconds: 1 }
  expect(await refusedAutomation('automation.create', RANGER_THREAD, { bot, precheck })).toBe(true)
  const on = (id: string) => [{ id, source: 'webhook', event: 'call', rev: 0 }]
  const hooked = { bot, on: on('') }
  expect(await refusedAutomation('automation.create', RANGER_THREAD, hooked)).toBe(true)
  const removes = (automation: object) => {
    saved = { bot, ...automation }
    return refusedAutomation('automation.delete', RANGER_THREAD, { id: 'a1' })
  }
  expect(await removes({ bot: { ...bot, home: 'lea' } })).toBe(false)
  expect(await removes({ bot: { ...bot, home: 'ben' } })).toBe(true)
  // Made in Slack by the login they linked; and one in their Home that is for somebody else.
  const isFor = { kind: 'person', ...slack('U_LEA', 'lea').asker }
  expect(await removes({ bot: { ...bot, isFor } })).toBe(false)
  const bens = { ...isFor, userId: 'U_BEN', viaAccount: 'ben' }
  expect(await removes({ bot: { ...bot, home: 'lea', isFor: bens } })).toBe(true)
  // Their own, moved to another bot.
  saved = { bot: { ...bot, home: 'lea' } }
  const moved = (botId: string) =>
    refusedAutomation('automation.update', RANGER_THREAD, {
      id: 'a1',
      updates: { bot: { ...bot, botId } }
    })
  expect(await moved('ranger')).toBe(false)
  const checked = { id: 'a1', updates: { precheck } }
  expect(await refusedAutomation('automation.update', RANGER_THREAD, checked)).toBe(true)
  const hooks = (id: string) =>
    refusedAutomation('automation.update', RANGER_THREAD, { id: 'a1', updates: { on: on(id) } })
  expect(await hooks('')).toBe(true)
  expect(await hooks('hook-1')).toBe(false)
  expect(await moved('other')).toBe(true)
  saved = { bot: { ...bot, botId: 'other', home: 'lea' } }
  expect(await moved('ranger')).toBe(true)
  const pause = { id: 'a1', updates: { enabled: false } }
  for (const theirs of [{ home: 'lea' }, { isFor }]) {
    saved = { bot: { ...bot, ...theirs } }
    expect(await refusedAutomation('automation.update', RANGER_THREAD, pause)).toBe(false)
    saved = { bot: { ...bot, ...theirs, botId: 'other' } }
    expect(await refusedAutomation('automation.update', RANGER_THREAD, pause)).toBe(true)
  }
  saved = { bot: { ...bot, home: 'lea' } }
  const wait = { once: { by: 1 }, bot: { ...bot, chat: { sessionId: RANGER_THREAD } } }
  expect(await removes(wait)).toBe(true)
  // The owner's, though it runs in Lea's chat.
  expect(await removes({ bot: { ...bot, chat: { sessionId: RANGER_CHAT } } })).toBe(true)
  journals[RANGER_THREAD] = [message('m2', typed('ben'))]
  expect(await withHome(RANGER_THREAD)).toEqual(bot)
})

it('leaves someone Orca doesn’t know only the automations made for their own login', async () => {
  const bot = { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' }
  const dana = slack('U_DANA', undefined, { source: 'github' })
  journals[RANGER_THREAD] = [message('m1', dana)]
  expect(await refusedAutomation('automation.create', RANGER_THREAD, { bot })).toBe(false)
  const refused = (made: object) => {
    saved = { bot: { ...bot, ...made } }
    return Promise.all(
      [
        ['automation.update', { updates: { enabled: false } }],
        ['automation.update', { updates: { rrule: 'FREQ=DAILY' } }],
        ['automation.runNow', {}],
        ['automation.delete', {}]
      ].map(([method, params]) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows above.
        refusedAutomation(method as string, RANGER_THREAD, { id: 'a1', ...(params as object) })
      )
    )
  }
  expect(await refused({})).toEqual([true, true, true, true])
  expect(await refused({ home: 'lea' })).toEqual([true, true, true, true])
  const isFor = { kind: 'person', ...dana.asker, workspaceId: 'T1' }
  expect(await refused({ isFor })).toEqual([false, false, false, false])
  expect(await refused({ isFor: { ...isFor, userId: 'U_SOL' } })).toEqual([true, true, true, true])
})

it('leaves somebody whose name can’t be read no automation to make or change', async () => {
  const bot = { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' }
  await startWorker(UNREAD)
  for (const chat of [RANGER_THREAD, WORKER]) {
    expect(await run('bots.memory.forget', chat), chat).toEqual(REFUSED)
    expect(await refusedAutomation('automation.create', chat, { bot })).toBe(true)
    for (const made of [{}, { home: 'lea' }, { isFor: { kind: 'unknown', notOwner: true } }]) {
      saved = { bot: { ...bot, ...made } }
      expect(await refusedAutomation('automation.runNow', chat, { id: 'a1' })).toBe(true)
    }
  }
})

it.each(linked)('lets an Admin change what the owner’s automation does $how', async ({ by }) => {
  const bot = { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' } as const
  const edit = (chat: string) =>
    editedFor({ runtime }, chat, { bot, prompt: 'Old' }, { prompt: 'New' })
  const readsAs = async () =>
    (await whomReadIsFor(runtime, 'ranger', RANGER_THREAD, RANGER_THREAD)).turnFor
  journals[RANGER_THREAD] = [message('m1', by('lea'))]
  await expect(edit(RANGER_THREAD)).rejects.toThrow('Only the owner')
  await startWorker(by('ben'))
  for (const chat of [RANGER_THREAD, WORKER]) {
    expect(await edit(chat), chat).toEqual({})
  }
  // Without a team, and for what may be read, only the account that lets them ask counts.
  const lets = 'viaAccount' in by('ben').asker
  expect((await readsAs()) === 'someone_else').toBe(!lets)
  vi.spyOn(runtime.parts.bots.records.shareRoles, 'teamOf').mockReturnValue(undefined)
  journals[RANGER_THREAD] = [message('m1', by('ana'))]
  await (lets ? edit(RANGER_THREAD) : expect(edit(RANGER_THREAD)).rejects.toThrow('Only the owner'))
})

it.each(linked)('saves and finds a Member’s automation as theirs $how', async ({ by }) => {
  const bot = { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' }
  journals[RANGER_THREAD] = [message('m1', by('lea'))]
  expect(await withHome(RANGER_THREAD)).toEqual({ ...bot, home: 'lea' })
  saved = { bot: { ...bot, home: 'lea' } }
  expect(await refusedAutomation('automation.delete', RANGER_THREAD, { id: 'a1' })).toBe(false)
  saved = { bot }
  expect(await refusedAutomation('automation.delete', RANGER_THREAD, { id: 'a1' })).toBe(true)
})

it.each<[string, Record<string, unknown>[], joined?: Record<string, unknown>]>([
  ['a Member joined the owner’s turn', [typed()], typed('lea')],
  ['Orca continued a Member’s turn', [typed('lea'), { origin: 'restart-continuation' }]],
  ['Orca continued it twice, and an Admin joined', [typed('lea'), {}, {}], typed('ben')]
])('saves an automation as the Member’s when %s', async (_when, openers, joined) => {
  const turns = openers.flatMap((body, index) => [
    message(`u${index}`, body),
    {
      ...message(`t${index}`),
      body: {
        kind: 'turn' as const,
        turnId: `p${index}`,
        state: 'running' as const,
        userItemId: `u${index}`
      }
    }
  ])
  const turnItemId = `t${openers.length - 1}`
  journals[RANGER_THREAD] = joined
    ? [...turns, { ...message('j', joined), turnScope: { kind: 'turn' as const, turnItemId } }]
    : turns
  expect((await withHome(RANGER_THREAD)).home).toBe('lea')
  // Refused only when it is certain that it is a Member's turn alone.
  const alone = joined === undefined
  expect(await run('bots.memory.forget')).toEqual(alone ? REFUSED : 'ran')
})

it('puts no automation in a group room in a turn a Member has a part in', async () => {
  const seat = 'bot-group-member-ranger'
  runtimeBotGroups(runtime).store.put({
    id: 'group-1',
    name: 'Ops',
    hostId: 'local',
    revision: 1,
    folder: 'group-1',
    folderWorkspaceId: 'folder-group-1',
    createdAt: READ_AT,
    members: [{ botId: 'ranger', sessionId: seat }],
    replyMode: { kind: 'all' }
  })
  const room = {
    botId: 'ranger',
    runsIn: 'chat' as const,
    chat: { sessionId: seat },
    resultsTo: 'chat' as const
  }
  const saves = (...journal: (typeof journals)[string]) => {
    journals[RANGER_THREAD] = journal
    return assertBotGroupRoomAutomationCaller(room, RANGER_THREAD, {
      runtime,
      caller: LOCAL_CLI_RPC_CALLER
    })
  }
  const opened = (body: Record<string, unknown>) => [
    message('u0', body),
    {
      ...message('t0'),
      body: { kind: 'turn' as const, turnId: 'p0', state: 'running' as const, userItemId: 'u0' }
    }
  ]
  const joined = (body: Record<string, unknown>) => ({
    ...message('j', body),
    turnScope: { kind: 'turn' as const, turnItemId: 't0' }
  })
  const continued = message('u1', { origin: 'restart-continuation' })
  await saves(...opened(typed()))
  await saves(...opened(typed('ben')), joined(typed()))
  await saves(...opened(typed('ana')), continued)
  await expect(saves(...opened(UNREAD))).rejects.toThrow('human owner')
  await expect(saves(...opened(typed('lea')))).rejects.toThrow('human owner')
  await expect(saves(...opened(typed('lea')), continued)).rejects.toThrow('human owner')
  await expect(saves(...opened(typed()), joined(typed('lea')))).rejects.toThrow('human owner')
  await expect(saves(...opened(typed('lea')), joined(typed()))).rejects.toThrow('human owner')
})

it('refuses two Members in one turn what it refuses one, and saves no automation for them', async () => {
  journals[RANGER_THREAD] = [
    message('u0', typed('lea')),
    {
      ...message('t0'),
      body: { kind: 'turn' as const, turnId: 'p0', state: 'running' as const, userItemId: 'u0' }
    },
    { ...message('j', typed('ben')), turnScope: { kind: 'turn' as const, turnItemId: 't0' } }
  ]
  const bot = { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' }
  saved = { bot }
  const refusals = async () => [
    (await run('bots.memory.forget')) !== 'ran',
    (await run('bots.update')) !== 'ran',
    (await run('google.disconnect')) !== 'ran',
    await refusedAutomation('automation.delete', RANGER_THREAD, { id: 'a1' }),
    await refusedAutomation('automation.create', RANGER_THREAD, {}),
    await refusedAutomation('automation.create', RANGER_THREAD, { bot: { ...bot, botId: 'other' } })
  ]
  // A Member and an Admin.
  expect(await refusals()).toEqual(Array(6).fill(false))
  await saveTeam({ lea: 'member', ben: 'member' })
  expect(await refusals()).toEqual(Array(6).fill(true))
  // Either one's own: not certain that they are the one who asks.
  saved = { bot: { ...bot, home: 'lea' } }
  expect(await refusedAutomation('automation.delete', RANGER_THREAD, { id: 'a1' })).toBe(true)
  await expect(withHome(RANGER_THREAD)).rejects.toThrow('send that again on its own')
  journals[RANGER_THREAD] = [message('u1', typed('ben'))]
  expect((await withHome(RANGER_THREAD)).home).toBe('ben')
})

it('still asks who wants it after Orca continued a turn of somebody it can’t name twice', async () => {
  journals[RANGER_THREAD] = [
    message('m1', { typedBy: { by: 'device', deviceId: 'd-x', own: false } }),
    message('m2', { origin: 'restart-continuation' })
  ]
  const again = asMessage(message('m3', { origin: 'restart-continuation' }).body)
  const said = await lines.line(RANGER_THREAD, again, false)
  expect(said?.text).toContain('first ask who wants it')
})

it('keeps a Member’s rule when an Admin joins the turn Orca continued', async () => {
  journals[RANGER_THREAD] = [message('m1', typed('lea'))]
  const goesOn = message('m2', { origin: 'restart-continuation' })
  const again = await lines.line(RANGER_THREAD, asMessage(goesOn.body), false)
  expect(again?.text).toContain('a Member writes here: "Lea"')
  again?.given()
  journals[RANGER_THREAD].push(goesOn)
  expect(
    await lines.line(RANGER_THREAD, asMessage(message('m3', typed('ben')).body), true)
  ).toBeNull()
})

it('tells the bot who writes once, holds a turn a Member joins to their rule, and names no email', async () => {
  const says = async (body: Record<string, unknown>, joins = false) => {
    const item = message('new', body)
    const said = await lines.line(RANGER_THREAD, asMessage(item.body), joins)
    said?.given()
    journals[RANGER_THREAD] = joins ? [...(journals[RANGER_THREAD] ?? []), item] : [item]
    return said?.text ?? null
  }
  expect(await says(typed())).toBeNull()
  expect(await says(typed('ben'))).toContain('an Admin writes here: "Ben"')
  expect(await says(typed('ben'))).toBeNull()
  const member = await says(typed('lea'), true)
  expect(member).toContain('a Member writes here: "Lea"')
  expect(member).toContain('holds for the whole turn')
  expect(member).not.toContain('@')
  // The Admin joins the same turn: the rule stays.
  expect(await says(typed('ben'), true)).toBeNull()
  expect(await says({ from: { agent: 'claude', orchestration: { message: 'other' } } })).toBeNull()
  expect(await says(typed())).toContain('from your owner')
  expect(await says(typed())).toBeNull()
  // Outside Orca nobody but the writer is named.
  const outside = await says(slack('U_LEA', 'lea'))
  expect(outside).toContain('a Member writes here')
  expect(outside).not.toContain('Ben')
  expect(await says(UNREAD)).toContain('may use you but not change you, as a Member')
  expect(await says(slack('U_LEA', 'lea'))).toContain('a Member writes here')
  // After a restart the agent hears it again, and the owner still gets the turn back.
  lines.forget(RANGER_THREAD)
  expect(await says({ origin: 'restart-continuation' })).toContain('a Member writes here')
})

it('tells an old chat of full access given by hand, and takes it back with the share', async () => {
  const says = async (body: Record<string, unknown>) => {
    const item = message('new', body)
    const said = await lines.line(RANGER_THREAD, asMessage(item.body), false)
    said?.given()
    journals[RANGER_THREAD] = [item]
    return said?.text ?? null
  }
  const throughTeam = shares
  const byHand = [{ ...share('lea', 'Lea'), shareId: 'by-hand-lea' }, ...shares.slice(1)]
  expect(await says(typed('lea'))).toContain('a Member writes here: "Lea"')
  shares = byHand
  expect(await says(typed('lea'))).toContain('from "Lea". They have full access to you now')
  expect(await says(typed('lea'))).toBeNull()
  shares = throughTeam
  expect(await says(typed('lea'))).toContain('a Member writes here: "Lea"')
  // After a restart the agent still has the Member's rule in its chat.
  lines.forget(RANGER_THREAD)
  shares = byHand
  expect(await says(typed('lea'))).toContain('They have full access to you now')
  // Somebody Orca can't name gets none of it.
  expect(await says(UNREAD)).toContain('may use you but not change you, as a Member')
  // Whoever has it no more is held to a Member's rule.
  expect(await says(typed('lea'))).toContain('They have full access to you now')
  shares = byHand.slice(1)
  expect(await says(typed('lea'))).toContain('a Member writes here')
})

/** A worker the owner's chat starts in a turn this message opened, in a chat of its own outside any bot. */
async function startWorker(opener: Record<string, unknown>) {
  serveLiveChats()
  journals[RANGER_THREAD] = [message('m1', opener)]
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const { id: runId } = db.runs.createRun({
    objective: 'Ranger run',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: caller(RANGER_THREAD).orcaSessionId
  })
  const { id: task } = db.tasks.createTask({ runId, spec: 'read the guide' })
  await h.call(
    'orchestration.dispatch',
    { task, to: `orca_session_id:${WORKER}`, from: `orca_session_id:${RANGER_THREAD}` },
    { runtime, orchestrationCaller: caller(RANGER_THREAD) }
  )
}

it('holds a worker to the turn that started it, and mail to whom it is for', async () => {
  await startWorker(typed('lea'))
  expect(await run('bots.memory.forget', WORKER)).toEqual(REFUSED)
  expect(await refusedAutomation('automation.create', WORKER, {})).toBe(true)
  const bot = { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' }
  expect(await refusedAutomation('automation.create', WORKER, { bot })).toBe(false)
  // Its report, after the owner wrote last.
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const dispatch = db.dispatchLookup.getActiveDispatchForIdentity(`orca_session_id:${WORKER}`)!
  const { id: messageId } = db.messages.insertMessage({
    from: `orca_session_id:${WORKER}`,
    to: `orca_session_id:${RANGER_THREAD}`,
    subject: 'done',
    type: 'worker_done',
    payload: JSON.stringify({ dispatchId: dispatch.id }),
    runId: dispatch.run_id
  })
  const mailed = message('m3', {
    from: { orchestration: { message: 'mail-notice', messages: [{ messageId }] } }
  })
  for (const before of [[], [message('m2', typed())]]) {
    journals[RANGER_THREAD] = [...before, mailed]
    expect(await run('bots.memory.forget')).toEqual(REFUSED)
    expect((await withHome(RANGER_THREAD)).home).toBe('lea')
  }
})

it.each<[string, Record<string, unknown>, RegExp | null]>([
  ['the owner', typed(), null],
  ['an Admin', typed('ben'), null],
  ['a Member', typed('lea'), /Only an Admin can do this/],
  ['someone who may only ask', slack('U_DANA'), /Only an Admin can do this/]
])('takes a check command for an automation of no bot from %s, or not', async (_, by, refusal) => {
  const create = vi
    .spyOn(runtime.parts.commands.automations, 'create')
    .mockRejectedValue(new Error('reached the store'))
  const make = async (chat: string, fields: object) => {
    const reply = await new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS }).dispatch(
      {
        id: 'r',
        authToken: 't',
        method: 'automation.create',
        params: {
          name: 'Digest',
          prompt: 'Read the guide',
          agentId: 'claude',
          workspaceMode: 'existing',
          rrule: 'FREQ=DAILY',
          dtstart: 1,
          callerSessionId: chat,
          ...fields
        }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    return reply.ok ? '' : reply.error.message
  }
  await startWorker(by)
  for (const chat of [RANGER_THREAD, WORKER]) {
    create.mockClear()
    const said = await make(chat, { precheck: { command: 'true', timeoutSeconds: 1 } })
    expect(said, chat).toMatch(refusal ?? /reached the store/)
    expect(create).toHaveBeenCalledTimes(refusal ? 0 : 1)
  }
})

import { randomUUID } from 'node:crypto'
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
  withCallerHome
} from '../../automations/runs-in-caller-chat'
import { runtimeBotGroups } from '../../../../../bots/groups/bot-group-runtime'
import { LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import { defineMethod } from '../../../core'
import { RpcDispatcher } from '../../../dispatcher'
import { memberTurnRefuses } from './member-turn'
import { readBotWriteTurn } from './write-turn'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { AUTOMATION_METHODS } from '../../automations/automations'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createOrchestrationRpcHarness } from '../../orchestration/rpc-test-harness'
import {
  caller,
  journals,
  dispatchWorker,
  message,
  runOf,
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

const REFUSED = expect.stringMatching(/^forbidden: Only an Admin can do this\.$/)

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

type Body = Record<string, unknown>
const LEA = leasChat[0]!
const OWNER = { kind: 'owner' } as const
const onPhone = (accountId: string, own: boolean) => ({
  typedBy: {
    by: 'device',
    deviceId: 'p1',
    accountId,
    own,
    phone: 'Phone',
    ...(own ? {} : { share: true })
  }
})
const automation = (of: Partial<AutomationBotTarget>) =>
  runOf({ botId: 'ranger', runsIn: 'new', resultsTo: 'chat', ...of })
const unplaced = { typedBy: { by: 'device', deviceId: 'd-x', own: false } }
const goesOn = { origin: 'restart-continuation' }

/** Mail as Orca keeps it, and the message that delivers it. */
const mailed = (add: (id: string) => void): Body => {
  const messageId = `msg_${randomUUID()}`
  add(messageId)
  return { from: { orchestration: { message: 'mail-notice', messages: [{ messageId }] } } }
}
const to = `orca_session_id:${RANGER_THREAD}`
/** A report of a worker that a turn for `people` started. */
const report = (...people: BotRequestAsker[]) =>
  mailed((id) => {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const dispatch = dispatchWorker(db)
    db.db
      .prepare('UPDATE dispatch_contexts SET acts_for = ? WHERE id = ?')
      .run(JSON.stringify(people), dispatch.id)
    const payload = JSON.stringify({ dispatchId: dispatch.id })
    const from = `orca_session_id:${WORKER}`
    db.messages.insertMessage({ id, from, to, subject: 'done', type: 'worker_done', payload })
    db.db.prepare('UPDATE dispatch_contexts SET status = ?').run('completed')
  })
/** Another bot's request, in a turn of `people` there. */
const request = (...people: BotRequestAsker[]) =>
  mailed((id) => {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    db.botRequests.admitBotRequest({
      rootKey: id,
      fromBotId: 'docs',
      toBotId: 'ranger',
      purpose: 'handoff',
      depth: 1,
      record: JSON.stringify({
        askers: people,
        askedBy: people,
        isFor: people,
        purpose: 'handoff'
      }),
      message: { id, from: 'bot:docs', to, subject: 'read it', type: 'handoff' }
    })
  })
/** The answer to a question on an item, which was asked for `people`. */
const answer = (...people: BotRequestAsker[]) =>
  mailed((id) => {
    const payload = JSON.stringify({ isFor: people })
    const from = BOT_ITEM_MAIL_SENDER
    const mail = { id, from, to, subject: 'answered', type: 'status' as const, payload }
    runtime.parts.orchestration
      .getOrchestrationDb()
      .messages.insertMessage({ ...mail, orcaAuthored: 'item-mail' })
  })
/** Mail an agent on Lea's own computer sent over her share. */
const fromLeasComputer = () =>
  mailed((id) => {
    const from = 'peer:lea'
    runtime.parts.orchestration.getOrchestrationDb().peerMail.insertPeerMailMessage({
      conversationId: 'c1',
      peerFingerprint: 'f1',
      remoteParty: 'agent',
      teammateAsker: LEA,
      message: { id, from, to, subject: 'answer', type: 'status' }
    })
  })

type Owns = 'owner' | 'Lea' | 'Ben' | 'Ana' | 'Dana' | 'nobody known'
// Each way a turn can start, after a turn of somebody else, and whose it is.
it.each<[start: string, opens: () => Body, whose: Owns, told?: string]>([
  ['the owner at this computer', () => typed(), 'owner'],
  ['the owner on their phone', () => onPhone('maya', true), 'owner'],
  ['a Member on their computer', () => typed('lea'), 'Lea'],
  ['a Member on their phone', () => onPhone('lea', false), 'Lea'],
  ['an Admin on their computer', () => typed('ben'), 'Ben'],
  ['somebody who has it by hand', () => typed('ana'), 'Ana'],
  [
    'the owner in Slack',
    () => ({ ...slack('U_MAYA'), asker: { ...slack('U_MAYA').asker, role: 'owner' } }),
    'owner'
  ],
  ['a Member in Slack', () => slack('U_LEA', 'lea'), 'Lea'],
  ['somebody in Slack without Orca', () => slack('U_DANA'), 'Dana'],
  ['a chat app’s message that names nobody', () => ({ origin: 'connector' }), 'nobody known'],
  ['a computer of an account Orca can’t place', () => unplaced, 'nobody known', 'first ask who'],
  ['an agent by command line', () => ({ typedBy: { by: 'agent' } }), 'nobody known', ''],
  ['an automation of the owner', () => automation({}), 'owner'],
  ['an automation of a Member', () => automation({ home: 'lea' }), 'Lea'],
  ['one a Member’s helper made', () => automation({ isFor: LEA }), 'Lea'],
  [
    'one of a Member that several people asked for',
    () => automation({ home: 'lea', isFor: { kind: 'unknown', notOwner: true } }),
    'Lea'
  ],
  [
    'one that several people’s helper made',
    () => automation({ isFor: { kind: 'unknown', notOwner: true } }),
    'nobody known',
    'first ask who'
  ],
  ['a report of the owner’s worker', () => report(OWNER), 'owner'],
  ['a report of a Member’s worker', () => report(LEA), 'Lea'],
  ['another bot’s request for the owner', () => request(OWNER), 'owner'],
  ['another bot’s request for a Member', () => request(LEA), 'Lea'],
  ['mail from a Member’s computer', fromLeasComputer, 'Lea'],
  ['an answer to what was asked for the owner', () => answer(OWNER), 'owner'],
  ['an answer to what was asked for a Member', () => answer(LEA), 'Lea'],
  ['Orca going on for the owner', () => goesOn, 'owner'],
  ['Orca going on for a Member', () => goesOn, 'Lea']
])('knows whose turn it is: %s', async (_start, opens, whose, says) => {
  const opening = opens()
  const goingOn = opening === goesOn
  const turnOf = (body: Body, at: number) => [
    message(`u${at}`, body),
    message(`t${at}`, { kind: 'turn', turnId: `p${at}`, state: 'running', userItemId: `u${at}` })
  ]
  const told = async (body: Body) => {
    const said = await lines.line(RANGER_THREAD, asMessage(message('new', body).body), false)
    said?.given()
    return said?.text ?? ''
  }
  // Somebody else wrote before, unless Orca goes on for them.
  const before = typed((whose === 'Lea') === goingOn ? 'lea' : undefined)
  journals[RANGER_THREAD] = []
  await told(before)
  journals[RANGER_THREAD] = turnOf(before, 0)
  const rule = await told(opening)
  journals[RANGER_THREAD].push(...turnOf(opening, 1))
  const { turn } = (await readBotWriteTurn(runtime, RANGER_THREAD, undefined))!
  const names = (turn.wrote ?? []).map((one) => {
    const id = one.kind === 'person' && one.role !== 'owner' && (one.viaAccount ?? one.userId)
    const known: Record<string, Owns> = { lea: 'Lea', ben: 'Ben', ana: 'Ana', U_DANA: 'Dana' }
    return id ? known[id] : one.kind === 'unknown' ? 'nobody known' : 'owner'
  })
  expect(new Set(names)).toEqual(new Set([whose]))
  expect(await run('bots.memory.forget')).toEqual(whose === 'Lea' ? REFUSED : 'ran')
  expect((await withHome(RANGER_THREAD)).home).toBe(whose === 'Lea' ? 'lea' : undefined)
  const rules: Record<Owns, string> = {
    owner: 'this message is from your owner',
    Lea: 'a Member writes here',
    Ben: 'an Admin writes here',
    Ana: 'They have full access',
    Dana: 'this message is from somebody else',
    'nobody known': 'this message is from somebody else'
  }
  // Told once: who Orca goes on for heard it before.
  const heard = says ?? (goingOn ? '' : rules[whose])
  expect(rule).toEqual(heard && expect.stringContaining(heard))
})

it('goes on for whose the mail was, and leaves mail nobody is known for to whoever wrote before', async () => {
  const opened = (at: number, body: Body) => [
    message(`u${at}`, body),
    message(`t${at}`, { kind: 'turn', turnId: `p${at}`, state: 'running', userItemId: `u${at}` })
  ]
  const nobodys = { from: { orchestration: { message: 'other' } } }
  for (const [bodies, home, refused] of [
    [[typed(), report(LEA), goesOn], 'lea', true],
    [[typed('lea'), report(OWNER), goesOn], undefined, false],
    [[typed('lea'), nobodys], 'lea', false],
    [[typed('lea'), typed(), nobodys], undefined, false]
  ] as const) {
    journals[RANGER_THREAD] = bodies.flatMap((body, at) => opened(at, body))
    expect((await withHome(RANGER_THREAD)).home).toBe(home)
    expect(await run('bots.memory.forget')).toEqual(refused ? REFUSED : 'ran')
  }
})

it.each<[string, Record<string, unknown>[], refused: boolean, chat?: string]>([
  ['the owner', [typed()], false],
  ['an Admin', [typed('ben')], false],
  ['someone it was shared with by hand', [typed('ana')], false],
  ['someone without Orca who may ask in Slack', [slack('U_DANA')], false],
  ['a Member in Slack, by their linked login', [slack('U_LEA', 'lea')], true],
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
  expect(homeOf('ana')).toEqual({ accountId: 'ana' })
})

it('reads nothing for a bot without a team', () => {
  vi.spyOn(runtime.parts.bots.records.shareRoles, 'teamOf').mockReturnValue(undefined)
  const caller = { caller: LOCAL_CLI_RPC_CALLER }
  expect(memberTurnRefuses(runtime, 'bots.update', {}, RANGER_THREAD, caller)).toBe(false)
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
  expect(await says({ origin: 'connector' })).toContain('from somebody else')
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
  expect(await says({ origin: 'connector' })).toContain('no longer counts')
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
  ['someone who may only ask', slack('U_DANA'), /can add a check command/]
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
  // Without one, whoever may only ask still makes it.
  if ('asker' in by) {
    expect(await make(WORKER, {})).toMatch(/reached the store/)
  }
})

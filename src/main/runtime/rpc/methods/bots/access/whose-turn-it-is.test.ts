// The table of every way a turn of a bot with a team can start, and whose it is for everything that asks:
// the bot's own commands, what it is told about who writes, an automation it saves, and whether a change
// to its soul needs a yes.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import { askedBy, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { requestAskedBy, requestAskersOf } from '../../../../../bots/access/bot-request-askers-of'
import { turnsWorkIsFor } from '../../../../../bots/turns/bot-turn-for'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import { BotShareRoles } from '../../../../../bots/team-share/bot-share-roles'
import { createBotWriterLines } from '../../../../../bots/turns/bot-writer-line'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER,
  type RpcCallerIdentity
} from '../../../callers/rpc-caller-identity'
import { withCallerHome } from '../../automations/runs-in-caller-chat'
import {
  caller,
  dispatchWorker,
  DOCS_CHAT,
  journals,
  message,
  RANGER_CHAT,
  RANGER_THREAD,
  resetBotChat,
  runOf,
  setupBotMail,
  WORKER
} from '../../orchestration/messaging/bot-recipient.test-fixture'
import { RpcDispatcher } from '../../../dispatcher'
import { createOrchestrationRpcHarness } from '../../orchestration/rpc-test-harness'
import { BOT_METHODS } from '../../bots'
import { BOT_CHATS_METHODS } from '../../bots-chats'
import { newHomeFirstMessageAsk } from '../../../../../bots/chats/bot-home-first-message-asker'
import * as chatList from '../chats/chat-list'
import { askForBotChange } from '../wishes/ask-for-bot-change'
import { readBotTurn } from '../../orchestration/messaging/bot-recipient'
import { chatsOfMembersTurn, memberTurnRefuses } from './member-turn'
import { readBotWriteTurn } from './write-turn'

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

const NOW = 1_800_000_000_000
const h = createOrchestrationRpcHarness()
let folder = ''
let runtime: ReturnType<typeof setupBotMail>['runtime']
let ownHomeChatId: string | null = null

// Lea is a Member and Ben an Admin of the team; Ana has the bot by hand.
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'orca-whose-turn-'))
  const mail = setupBotMail(h)
  runtime = mail.runtime
  ownHomeChatId = null
  const shares = Object.entries({ lea: 'team-t1-lea', ben: 'team-t1-ben', ana: 'share-ana' }).map(
    ([accountId, shareId]) => ({
      kind: 'account' as const,
      shareId,
      accountId,
      name: accountId,
      email: `${accountId}@example.invalid`,
      addedAt: 1,
      acceptedAt: 2
    })
  )
  const bots = ['ranger', 'docs'].map((id) =>
    makeTestBot({ id, name: 'Scout', shares, chatSessionId: ownHomeChatId })
  )
  const list = () => bots.map((bot) => ({ ...bot, chatSessionId: ownHomeChatId }))
  vi.spyOn(runtime.parts.bots.records, 'list').mockImplementation(list)
  const file = () => join(folder, 'roles.json')
  const shareRoles = new BotShareRoles({ file, bots: list, now: () => NOW, changed: () => {} })
  Object.assign(runtime.parts.bots.records, { shareRoles })
  const people = [
    { accountId: 'lea', role: 'member' as const },
    { accountId: 'ben', role: 'admin' as const }
  ]
  const team = { key: 't1', orgId: 'acme', teamName: 'Acme', ownerId: 'maya', readAt: NOW, people }
  await shareRoles.saveTeams(new Map(bots.map(({ id }) => [id, team])))
  mail.db.botConversationActsFor.recordBotConversationActsFor(RANGER_THREAD, {
    actsFor: [{ kind: 'owner' }]
  })
})
afterEach(() => {
  h.cleanup()
  rmSync(folder, { recursive: true, force: true })
})

function asMessage(body: AgentJournalItemBody): AgentJournalMessageItem {
  if (body.kind !== 'message') {
    throw new Error('not a message')
  }
  return body
}
const refused = async () =>
  memberTurnRefuses(runtime, 'bots.memory.forget', {}, RANGER_THREAD, {
    caller: LOCAL_CLI_RPC_CALLER
  })
const refusedIn = (chat: string) =>
  memberTurnRefuses(runtime, 'bots.memory.forget', {}, chat, {
    caller: LOCAL_CLI_RPC_CALLER
  })
const savedFor = async () =>
  (
    await withCallerHome(runtime, RANGER_THREAD, {
      botId: 'ranger',
      runsIn: 'new',
      resultsTo: 'chat'
    })
  ).home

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

type Body = Record<string, unknown>
const LEA = {
  kind: 'person',
  source: 'orca',
  userId: 'lea',
  name: 'Lea',
  workspaceId: null,
  role: 'member'
} as const
/** A Member by the login they linked on GitHub, and somebody there whom Orca doesn't know. */
const ON_GITHUB = { ...LEA, source: 'github', userId: '77', workspaceId: 'acme' } as const
const LEA_ON_GITHUB = { ...ON_GITHUB, viaAccount: 'lea' } as const
const DANA_ON_GITHUB = { ...ON_GITHUB, userId: 'U_DANA', name: 'Dana' } as const
const ANA = { ...LEA, userId: 'ana', name: 'Ana' }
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
/** Another bot's request, as Orca records the turn there that sent it. */
type Sent = Record<'askers' | 'askedBy' | 'isFor', BotRequestAsker[]>
const requestOf = (sent: Sent) =>
  mailed((id) => {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    db.botRequests.admitBotRequest({
      rootKey: id,
      fromBotId: 'docs',
      toBotId: 'ranger',
      purpose: 'handoff',
      depth: 1,
      record: JSON.stringify({ ...sent, purpose: 'handoff' }),
      message: { id, from: 'bot:docs', to, subject: 'read it', type: 'handoff' }
    })
  })
const request = (...people: BotRequestAsker[]) =>
  requestOf({ askers: people, askedBy: people, isFor: people })
/** One the other bot sends in the turn this message opens there. */
const requestFrom = async (body: Body) => {
  journals[DOCS_CHAT] = [message('d0', body)]
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const { turn } = await readBotTurn(runtime, db, DOCS_CHAT)
  return requestOf({
    askers: requestAskersOf(turn),
    askedBy: requestAskedBy(turn),
    isFor: turnsWorkIsFor(turn)
  })
}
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

type Owns = 'owner' | 'Lea' | 'Ben' | 'Ana' | 'Dana' | 'somebody unknown' | 'nobody known'
// Each way a turn can start, after a turn of somebody else, and whose it is.
it.each<[start: string, opens: () => Body | Promise<Body>, whose: Owns, told?: string]>([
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
  ['a Member on GitHub', () => slack('77', 'lea', { source: 'github' }), 'Lea'],
  ['an Admin on GitHub', () => slack('78', 'ben', { source: 'github' }), 'Ben'],
  [
    'a Member in Slack who was added by hand',
    () => slack('U_LEA', undefined, { sharedAccount: 'lea' }),
    'Lea'
  ],
  [
    'somebody on GitHub without Orca',
    () => slack('U_DANA', undefined, { source: 'github' }),
    'Dana'
  ],
  ['a chat app’s message that names nobody', () => ({ origin: 'connector' }), 'somebody unknown'],
  ['a computer of an account Orca can’t place', () => unplaced, 'nobody known', 'first ask who'],
  ['an agent by command line', () => ({ typedBy: { by: 'agent' } }), 'nobody known', ''],
  ['an automation of the owner', () => automation({}), 'owner'],
  ['an automation of a Member', () => automation({ home: 'lea' }), 'Lea'],
  ['one a Member’s helper made', () => automation({ isFor: LEA }), 'Lea'],
  ['one made for a Member on GitHub', () => automation({ isFor: LEA_ON_GITHUB }), 'Lea'],
  ['one made for somebody without Orca', () => automation({ isFor: DANA_ON_GITHUB }), 'Dana'],
  [
    'one of a Member that several people asked for',
    () => automation({ home: 'lea', isFor: { kind: 'unknown', notOwner: true } }),
    'Lea'
  ],
  [
    'one that several people’s helper made',
    () => automation({ isFor: { kind: 'unknown', notOwner: true } }),
    'somebody unknown'
  ],
  ['a report of the owner’s worker', () => report(OWNER), 'owner'],
  ['a report of a Member’s worker', () => report(LEA), 'Lea'],
  ['a report of a worker of a Member on GitHub', () => report(LEA_ON_GITHUB), 'Lea'],
  ['a report of a worker of somebody without Orca', () => report(DANA_ON_GITHUB), 'Dana'],
  ['another bot’s request for the owner', () => request(OWNER), 'owner'],
  ['another bot’s request for a Member', () => request(LEA), 'Lea'],
  ['another bot’s request for a Member on GitHub', () => request(LEA_ON_GITHUB), 'Lea'],
  [
    'one an automation there sent, made for a Member',
    () => requestOf({ askers: [ANA], askedBy: [OWNER], isFor: [askedBy(LEA)] }),
    'Lea'
  ],
  [
    'one an automation there sent, made by a Member’s helper',
    () => requestFrom(automation({ isFor: LEA })),
    'Lea'
  ],
  [
    'the same, handed on by a second bot',
    async () => requestFrom(await requestFrom(automation({ isFor: LEA }))),
    'Lea'
  ],
  [
    'one an automation there sent, made by several people’s helper',
    () => requestFrom(automation({ isFor: { kind: 'unknown', notOwner: true } })),
    'somebody unknown'
  ],
  [
    'one sent there for a chat app’s message that names nobody',
    () => requestFrom({ origin: 'connector' }),
    'somebody unknown'
  ],
  [
    'that one, handed on by a second bot',
    async () => requestFrom(await requestFrom({ origin: 'connector' })),
    'somebody unknown'
  ],
  [
    'one sent there by a Member on GitHub',
    () => requestFrom(slack('77', 'lea', { source: 'github' })),
    'Lea'
  ],
  [
    'one the owner sent from a Member’s chat there',
    () => requestOf({ askers: [LEA], askedBy: [OWNER], isFor: [OWNER, LEA] }),
    'owner'
  ],
  ['mail from a Member’s computer', fromLeasComputer, 'Lea'],
  ['an answer to what was asked for the owner', () => answer(OWNER), 'owner'],
  ['an answer to what was asked for a Member', () => answer(LEA), 'Lea'],
  ['an answer to what was asked for somebody without Orca', () => answer(DANA_ON_GITHUB), 'Dana'],
  ['Orca going on for the owner', () => goesOn, 'owner'],
  ['Orca going on for a Member', () => goesOn, 'Lea']
])('knows whose turn it is: %s', async (_start, opens, whose, says) => {
  const opening = await opens()
  const goingOn = opening === goesOn
  const turnOf = (body: Body, at: number) => [
    message(`u${at}`, body),
    message(`t${at}`, { kind: 'turn', turnId: `p${at}`, state: 'running', userItemId: `u${at}` })
  ]
  const lines = createBotWriterLines(runtime)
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
  const nameOf = (one: BotRequestAsker): Owns | undefined => {
    const id =
      one.kind === 'person' &&
      one.role !== 'owner' &&
      (one.viaAccount ?? one.sharedAccount ?? one.userId)
    const known: Record<string, Owns> = { lea: 'Lea', ben: 'Ben', ana: 'Ana', U_DANA: 'Dana' }
    return id
      ? known[id]
      : one.kind !== 'unknown'
        ? 'owner'
        : one.notOwner
          ? 'somebody unknown'
          : 'nobody known'
  }
  expect(new Set((turn.wrote ?? []).map(nameOf))).toEqual(new Set([whose]))
  expect(await refused()).toBe(['Lea', 'Dana', 'somebody unknown'].includes(whose))
  expect(await savedFor()).toBe(whose === 'Lea' ? 'lea' : undefined)
  // Their own words may change the soul at once; what Orca passes on for them waits for a yes.
  const make = vi.spyOn(runtime.parts.bots.botWishes, 'make')
  make.mockResolvedValue({ id: 'w1', again: false })
  const change = { file: 'soul', old: '', next: 'Be brief.', title: 'brief', why: 'asked' } as const
  const orchestrationCaller = caller(RANGER_THREAD)
  const { kind } = await askForBotChange(change, { runtime, orchestrationCaller })
  const passedOn = 'from' in opening || 'automationRun' in opening
  const mayChange = whose === 'owner' || whose === 'Ben' || whose === 'Ana'
  expect(kind).toBe(mayChange && !passedOn ? 'allowed' : 'asked')
  if (kind === 'asked') {
    expect((make.mock.calls[0]?.[0].people ?? []).map(nameOf)).toContain(whose)
  }
  const rules: Record<Owns, string> = {
    owner: 'this message is from your owner',
    Lea: 'a Member writes here',
    Ben: 'an Admin writes here',
    Ana: 'They have full access',
    Dana: 'know from your team writes here',
    'somebody unknown': 'know from your team writes here',
    'nobody known': 'this message is from somebody else'
  }
  // Told once: who Orca goes on for heard it before.
  const heard = says ?? (goingOn ? '' : rules[whose])
  expect(rule).toEqual(heard && expect.stringContaining(heard))
})

it.each<[string, BotRequestAsker[], boolean]>([
  ['two people without Orca', [DANA_ON_GITHUB], true],
  ['a Member and somebody else', [LEA_ON_GITHUB], true],
  ['an Admin and somebody else', [{ ...ON_GITHUB, viaAccount: 'ben' }], false],
  ['the owner and somebody else', [OWNER], false]
])('reads a report of work that several people asked for: %s', async (_who, people, isRefused) => {
  const body = report(
    ...people.map((one) =>
      one.kind === 'person' ? { ...askedBy(one), relayed: true as const } : one
    ),
    { kind: 'unknown', notOwner: true }
  )
  journals[RANGER_THREAD] = [
    message('u0', body),
    message('t0', { kind: 'turn', turnId: 'p0', state: 'running', userItemId: 'u0' })
  ]
  expect(await refused()).toBe(isRefused)
})

it('goes on for whose the mail was, and leaves mail nobody is known for to whoever wrote before', async () => {
  const opened = (at: number, body: Body) => [
    message(`u${at}`, body),
    message(`t${at}`, { kind: 'turn', turnId: `p${at}`, state: 'running', userItemId: `u${at}` })
  ]
  const nobodys = { from: { orchestration: { message: 'other' } } }
  for (const [bodies, home, isRefused] of [
    [[typed(), report(LEA), goesOn], 'lea', true],
    [[typed('lea'), report(OWNER), goesOn], undefined, false],
    [[typed('lea'), nobodys], 'lea', false],
    [[typed('lea'), typed(), nobodys], undefined, false]
  ] as const) {
    journals[RANGER_THREAD] = bodies.flatMap((body, at) => opened(at, body))
    expect(await savedFor()).toBe(home)
    expect(await refused()).toBe(isRefused)
  }
})

it('lists every chat in a turn of somebody who sees them all, else this one and the Member’s', async () => {
  const row = { title: null, lastActivityAt: 1, lastAsked: null, lastSaid: null, closed: false }
  const rows = [
    { ...row, id: RANGER_THREAD, self: true, home: false },
    { ...row, id: DOCS_CHAT, self: false, home: true, homeOf: { accountId: 'lea' } },
    { ...row, id: WORKER, self: false, home: false }
  ]
  const listed = async (body: Body) => {
    journals[RANGER_THREAD] = [message('m1', body)]
    const keeps = await chatsOfMembersTurn(runtime, RANGER_THREAD, 'ranger')
    return keeps && rows.map(keeps)
  }
  expect(await listed(typed('lea'))).toEqual([true, true, false])
  expect([await listed(typed()), await listed(typed('ben'))]).toEqual([null, null])
  // Nobody can be read: no message opened a turn.
  journals[RANGER_THREAD] = []
  const keeps = await chatsOfMembersTurn(runtime, RANGER_THREAD, 'ranger')
  expect(keeps && rows.map(keeps)).toEqual([true, false, false])
})

it('limits the chats only for the bot’s own commands, never for the owner’s window', async () => {
  const chat = { title: null, lastActivityAt: 1, lastAsked: null, lastSaid: null, closed: false }
  const rows = [DOCS_CHAT, WORKER].map((id) => ({ ...chat, id, self: false, home: false }))
  vi.spyOn(chatList, 'readBotChats').mockResolvedValue(rows)
  const dispatcher = new RpcDispatcher({ runtime, methods: BOT_CHATS_METHODS })
  const params = { botId: 'ranger', callerSessionId: RANGER_THREAD, all: true }
  const listed = (from: RpcCallerIdentity) =>
    dispatcher.dispatch(
      { id: 'r1', authToken: 't', method: 'bots.chats', params },
      { caller: from }
    )
  // A new chat, and one whose newest turn a Member started.
  for (const turns of [[], [message('m1', typed('lea'))]]) {
    journals[RANGER_THREAD] = turns
    expect(await listed(LOCAL_CLI_RPC_CALLER)).toMatchObject({ result: { chats: [] } })
    expect(await listed(DESKTOP_RPC_CALLER)).toMatchObject({ result: { chats: rows } })
  }
})

it('lists for a helper outside the bot’s home what whoever it works for sees', async () => {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const dispatch = dispatchWorker(db)
  const terminal = { terminalHandle: `orca_session_id:${WORKER}` }
  const chat = { title: null, lastActivityAt: 1, lastAsked: null, lastSaid: null, closed: false }
  const rows = ['lea', 'ben'].map((accountId) => ({
    ...chat,
    id: DOCS_CHAT,
    self: false,
    home: true,
    homeOf: { accountId }
  }))
  const listed = async (accountId: string) => {
    const actsFor = JSON.stringify([askedBy({ ...LEA, userId: accountId })])
    db.db
      .prepare(
        'UPDATE dispatch_contexts SET acts_for = ?, creator_orca_session_id = ? WHERE id = ?'
      )
      .run(actsFor, RANGER_THREAD, dispatch.id)
    const keeps = await chatsOfMembersTurn(runtime, undefined, undefined, terminal)
    return keeps && rows.map(keeps)
  }
  expect([await listed('lea'), await listed('ben')]).toEqual([[true, false], null])
})

it('keeps a Member as the asker of a New Home Chat’s first message', async () => {
  const turn = (itemId: string, userItemId: string) => ({
    ...message(itemId),
    body: {
      kind: 'turn' as const,
      turnId: `p-${itemId}`,
      state: 'running' as const,
      userItemId
    }
  })
  journals[RANGER_CHAT] = [message('u0', typed('lea')), turn('t0', 'u0')]
  const bot = runtime.parts.bots.records.list()[0]!
  const askers = await newHomeFirstMessageAsk(runtime, bot, { accountId: 'lea' }, RANGER_CHAT)
  expect(askers).toEqual([
    expect.objectContaining({ kind: 'person', source: 'orca', userId: 'lea', role: 'member' })
  ])
  // A Home with no calling turn keeps its own person as the asker.
  expect(await newHomeFirstMessageAsk(runtime, bot, { accountId: 'lea' }, undefined)).toEqual(
    askers
  )
  // The new Home's first turn reads that asker, so the Member guard still refuses bot changes.
  journals[RANGER_CHAT] = [message('u1', { askedBy: askers }), turn('t1', 'u1')]
  expect(await refusedIn(RANGER_CHAT)).toBe(true)
  journals[RANGER_CHAT] = [message('u2', { askedBy: [{ kind: 'owner' }] }), turn('t2', 'u2')]
  expect(await refusedIn(RANGER_CHAT)).toBe(false)
})

it('stamps a continued turn’s Member askers on a New Home Chat’s first message', async () => {
  const turn = (itemId: string, userItemId: string) => ({
    ...message(itemId),
    body: {
      kind: 'turn' as const,
      turnId: `p-${itemId}`,
      state: 'running' as const,
      userItemId
    }
  })
  journals[RANGER_CHAT] = [
    message('u0', typed('lea')),
    turn('t0', 'u0'),
    message('u1', { origin: 'restart-continuation' }),
    turn('t1', 'u1')
  ]
  const bot = runtime.parts.bots.records.list()[0]!
  const askers = await newHomeFirstMessageAsk(runtime, bot, { accountId: 'lea' }, RANGER_CHAT)
  expect(askers).toEqual([
    expect.objectContaining({ kind: 'person', source: 'orca', userId: 'lea', role: 'member' })
  ])
  journals[RANGER_CHAT] = [message('u1', { askedBy: askers }), turn('t1', 'u1')]
  expect(await refusedIn(RANGER_CHAT)).toBe(true)
})

it('stops a New Home reset when the calling turn cannot be read', async () => {
  ownHomeChatId = RANGER_CHAT
  const bot = runtime.parts.bots.records.list()[0]!
  const descriptor = Object.getOwnPropertyDescriptor(journals, RANGER_CHAT)
  Object.defineProperty(journals, RANGER_CHAT, {
    configurable: true,
    enumerable: true,
    get: () => {
      throw new Error('journal unreadable')
    }
  })
  try {
    await expect(newHomeFirstMessageAsk(runtime, bot, 'owner', RANGER_CHAT)).rejects.toThrow(
      'journal unreadable'
    )
    const reset = new RpcDispatcher({
      runtime,
      methods: BOT_METHODS.filter((method) => method.name === 'bots.chat.reset')
    })
    const reply = await reset.dispatch(
      {
        id: 'r',
        authToken: 't',
        method: 'bots.chat.reset',
        params: { botId: 'ranger', callerSessionId: RANGER_CHAT, firstMessage: 'continue' },
        orchestrationCompatibilityEvidence: { agentSessionId: RANGER_CHAT }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(reply.ok).toBe(false)
    if (!reply.ok) {
      expect(reply.error.message).toContain('journal unreadable')
    }
    expect(resetBotChat).not.toHaveBeenCalled()
  } finally {
    if (descriptor) {
      Object.defineProperty(journals, RANGER_CHAT, descriptor)
    } else {
      Reflect.deleteProperty(journals, RANGER_CHAT)
    }
  }
})

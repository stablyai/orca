// Whose work a turn is: whoever asked for it. An answer, a comment or the chat's own people never make it
// anybody else's; where one who asked may only ask, it keeps to their limits.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type { AutomationUpdateInput } from '#shared/automations/automation-definition'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { askersDeliveryId } from '../../../../../external-conversations/external-conversation-turn-opener'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { startedWorkIsFor, whomReadIsFor } from '../../../../../bots/turns/bot-read-for'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { editedFor, withWhomItIsFor } from '../../automations/runs-in-caller-chat'
import { sendBotItemMail } from '../../bots/items/items-mail'
import { BOT_ITEMS_WRITE_METHODS } from '../../bots/items/write-methods'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { BotRequestOutcome } from '../../../../orchestration/db/bot-requests/bot-request-outcomes'
import { workerMailIsFor } from './bot-request-record'
import { tellSender, tellSenderHeld, tellSenderNotStarted } from './bot-request-sender-notice'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import {
  askedBy,
  caller,
  DOCS_CHAT,
  journals,
  memoryBotItemsRemote,
  message,
  RANGER_THREAD,
  runOf,
  serveLiveChats,
  setupBotMail,
  WORKER
} from './bot-recipient.test-fixture'

vi.mock(
  '../../../../../bots/chats/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/hosts/bot-structured-host',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('../../../../../bots/items/bot-item-question-notice', () => ({
  askingMove: () => undefined,
  notifyBotItemQuestion: () => {}
}))

type Body = Record<string, unknown>
const OWNER = { kind: 'owner' } as const
const DANA: BotRequestAsker = {
  kind: 'person',
  source: 'slack',
  userId: 'U_DANA',
  name: 'Dana',
  workspaceId: 'T1',
  role: 'member'
}
const digest: AutomationBotTarget = { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' }
const danas = { ...digest, isFor: DANA }
const typedOn = (more: Body) => ({ typedBy: { by: 'device', deviceId: 'd', ...more } })
const atComputer = { typedBy: { by: 'host' } }
const ownPhone = typedOn({ own: true })
const unplaced = typedOn({})
const otherAccount = typedOn({ accountId: 'a2', own: false })
const teammate = typedOn({ accountId: 'acct-sol', own: false })
const inSlack = askedBy('U_OWNER', 'Maya', 'owner')
const dana = askedBy('U_DANA', 'Dana')
const eli = askedBy('U_ELI', 'Eli')
const sols = askedBy('U_SOL', 'Sol')
const linkedDana = { asker: { ...dana.asker, viaAccount: 'acct-dana' } }
const fullSol = { ...sols, asker: { ...sols.asker, viaAccount: 'acct-sol' } }

// Each cell: whom a new automation is saved for (`*`: with no permission of theirs), whether the owner's
// and Dana's may be changed, and whom a read is for.
const OWNERS = 'owner ++ owner'
const UNSAID = 'owner ++ unsaid'
const NOBODY = 'owner ++ nobody'
const DANAS = 'Dana -+ Dana'
const PASSED_ON = 'Dana* -+ nobody'
const all = (cell: string) => Array.from({ length: 5 }, () => cell)
// Dana's answer never makes a read the owner's own.
const ofOwner = [OWNERS, OWNERS, UNSAID, OWNERS, OWNERS]
const ofDana = [DANAS, ...all(PASSED_ON).slice(1)]

const ofSol = ['Sol -- Sol', ...all('Sol* -- nobody').slice(1)]

const WAYS = ['plain', 'owner answers', 'Dana answers', 'since', 'and a comment'] as const

describe.each(['slack', 'plugin'])('whose work a turn is, asked in %s', (app) => {
  const account = app === 'slack' ? 'T1' : 'acme.chat/harbor//b1'
  /** The same, asked in this app. */
  const here = <T>(one: T): T =>
    JSON.parse(
      JSON.stringify(one).replaceAll('"slack', `"${app}`).replaceAll('"T1"', `"${account}"`)
    )
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>
  let items: BotItemsStore
  let mailedTo: number

  beforeEach(() => {
    mail = setupBotMail(harness)
    mail.bots[1]!.members = here(mail.bots[1]!.members)
    Object.assign(mail.runtime.parts.bots.getExternalConversationSeam()!, {
      replyTarget: () => ({
        key: { source: app, externalId: `${account}:C1:1712.1:UBOT` },
        turnId: 1,
        worktreeId: 'w'
      })
    })
    mail.bots[0]!.shares = [
      {
        kind: 'account',
        shareId: 's1',
        accountId: 'acct-sol',
        name: 'Sol',
        email: 'sol@example.com',
        addedAt: 1
      }
    ]
    vi.spyOn(mail.runtime.parts.bots.records.shareRoles, 'accessOf').mockReturnValue('none')
    serveLiveChats()
    items = BotItemsStore.open(':memory:')
    mailedTo = 0
    vi.spyOn(mail.runtime.parts.bots.botItems, 'store').mockReturnValue(memoryBotItemsRemote(items))
    vi.spyOn(mail.runtime.parts.bots.botItems, 'chatRootOf').mockImplementation((id) => id)
  })
  afterEach(() => {
    items.dispose()
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    harness.cleanup()
  })

  const context = (from = RANGER_THREAD) => ({
    runtime: mail.runtime,
    orchestrationCaller: caller(from)
  })
  /** One turn per list, oldest first, its later messages joining the first; the last is running. */
  const turns = (...all: readonly (readonly Body[])[]) => {
    journals[RANGER_THREAD] = here(all).flatMap(([opens, ...joins], at) => [
      message(`m${at}`, opens),
      message(`t${at}`, {
        kind: 'turn',
        turnId: `p${at}`,
        state: at === all.length - 1 ? 'running' : 'completed',
        userItemId: `m${at}`
      }),
      ...joins.map((body, n) => ({
        ...message(`j${at}-${n}`, body),
        turnScope: { kind: 'turn', turnItemId: `t${at}` } as const
      }))
    ])
  }
  const mailOf = (messages: { messageId: string; from?: string }[]) => ({
    from: {
      kind: 'agent',
      sessionId: WORKER,
      orchestration: { message: 'mail-notice', messages }
    }
  })
  const chatIs = (asker: BotRequestAsker) => {
    mail.db.db.prepare('DELETE FROM bot_conversation_acts_for').run()
    mail.db.botConversationActsFor.recordBotConversationActsFor(RANGER_THREAD, {
      actsFor: [here(asker)]
    })
  }
  const card = (workIsFor?: BotRequestAsker[]) =>
    items.add(
      {
        workIsFor,
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'thread', title: null },
        title: 'Read the guide',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD }
    ).uid
  const asks = (uid: string) =>
    BOT_ITEMS_WRITE_METHODS.find(({ name }) => name === 'bots.items.set')!.handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the set method's own params, lost when it is found by name.
      {
        item: String(items.get(uid)!.number),
        status: 'needs_you',
        ask: { questions: [{ prompt: 'Which one?', options: [] }] }
      } as never,
      context()
    )
  /** The turn the cards' owed mail wakes. */
  const cardsTurn = async () => {
    const { mails } = items.owedMail(mailedTo)
    for (const owed of mails) {
      mailedTo = Math.max(mailedTo, owed.id)
      await sendBotItemMail(mail.runtime, owed)
    }
    return mailOf(mails.map(({ id }) => ({ messageId: `msg_item_e${id}`, from: 'orca:items' })))
  }
  /** WORKER at a task the running turn gives it, and its report. */
  const helper = async (added?: Body) => {
    mail.db.db.prepare("UPDATE dispatch_contexts SET status = 'completed'").run()
    const { runs, tasks } = mail.db
    const run = runs.createRun({
      objective: 'Ranger run',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: caller(RANGER_THREAD).orcaSessionId
    })
    const task = tasks.createTask({ runId: run.id, spec: 'read the guide' })
    const to = `orca_session_id:${WORKER}`
    const from = `orca_session_id:${RANGER_THREAD}`
    await harness.call('orchestration.dispatch', { task: task.id, to, from }, context())
    if (added) {
      turns([added])
      await mail.send(RANGER_THREAD, { to, subject: 'And the map' })
    }
    const dispatchId = mail.db.dispatchLookup.getActiveDispatchForIdentity(to)!.id
    const payload = JSON.stringify({ dispatchId })
    const type = 'worker_done'
    const { id } = mail.db.messages.insertMessage({
      from: to,
      to: from,
      subject: 'done',
      type,
      payload,
      runId: run.id
    })
    return mailOf([{ messageId: id }])
  }
  /** Whom a new automation is saved for, whether the owner's and Dana's may be changed, and whom a read
   *  is for. */
  const cell = async (from = RANGER_THREAD, botId = 'ranger') => {
    const own = { ...digest, botId }
    const nameOf = (one?: BotRequestAsker) =>
      !one || one.kind === 'owner'
        ? 'owner'
        : one.kind === 'unknown'
          ? 'nobody'
          : `${one.name}${one.relayed ? '*' : ''}`
    const may = (bot: AutomationBotTarget) =>
      editedFor({ runtime: mail.runtime }, from, { bot, prompt: 'Old' }, { prompt: 'New' }).then(
        () => '+',
        () => '-'
      )
    const { isFor } = await withWhomItIsFor({ runtime: mail.runtime }, from, own)
    const saved = `${nameOf(isFor)} ${await may(own)}${await may({ ...own, isFor: here(DANA) })}`
    if (from === WORKER) {
      return saved
    }
    const { turnFor, person } = await whomReadIsFor(mail.runtime, botId, from, from)
    return `${saved} ${turnFor === 'someone_else' ? (person?.name ?? 'nobody') : (turnFor ?? 'unsaid')}`
  }
  const row = async (opens: readonly Body[], chat: BotRequestAsker) => {
    const cells: string[] = []
    for (const way of WAYS) {
      chatIs(chat)
      turns(opens)
      if (way !== 'plain') {
        const uid = card()
        await asks(uid)
        const person = way === 'Dana answers' && here({ accountId: 'slack:U_DANA', name: 'Dana' })
        items.ownerComment(uid, 'That', { kind: 'owner', ...(person ? { person } : {}) })
        if (way === 'and a comment') {
          items.ownerComment(uid, 'By the way', { kind: 'owner' })
        }
        turns(opens, ...(way === 'since' ? [[dana], [atComputer]] : []), [await cardsTurn()])
      }
      cells.push(await cell())
    }
    return cells
  }

  it.each<[string, readonly Body[], BotRequestAsker, string[]]>([
    ['owner at the computer, in the owner’s chat', [atComputer], OWNER, ofOwner],
    ['owner at the computer, in Dana’s chat', [atComputer], DANA, [UNSAID, ...ofOwner.slice(1)]],
    ['owner on their phone, in the owner’s chat', [ownPhone], OWNER, ofOwner],
    ['owner on their phone, in Dana’s chat', [ownPhone], DANA, all(NOBODY)],
    ['owner on an unplaced device, in the owner’s chat', [unplaced], OWNER, all(UNSAID)],
    ['owner on an unplaced device, in Dana’s chat', [unplaced], DANA, all(NOBODY)],
    ['device of another account, in the owner’s chat', [otherAccount], OWNER, all(NOBODY)],
    ['device of another account, in Dana’s chat', [otherAccount], DANA, all(NOBODY)],
    ['owner in Slack, in the owner’s chat', [inSlack], OWNER, ofOwner],
    ['owner in Slack, in Dana’s chat', [inSlack], DANA, [UNSAID, ...ofOwner.slice(1)]],
    ['Dana, in the owner’s chat', [dana], OWNER, ofDana],
    ['Dana, in Dana’s chat', [dana], DANA, ofDana],
    ['a teammate from their Orca, in the owner’s chat', [teammate], OWNER, ofSol],
    ['Dana joins the owner', [atComputer, dana], OWNER, [UNSAID, ...ofOwner.slice(1)]],
    ['the owner joins Dana', [dana, atComputer], OWNER, all(PASSED_ON)],
    ['Eli joins Dana', [dana, eli], OWNER, all(PASSED_ON)],
    [
      'Dana’s message came with the owner’s',
      [{ ...inSlack, carriedAskers: [dana.asker] }],
      OWNER,
      all(PASSED_ON)
    ],
    [
      'two messages of Dana’s came together',
      [{ ...dana, carriedAskers: [dana.asker] }],
      OWNER,
      ofDana
    ],
    [
      'Eli’s message came with Dana’s',
      [{ ...dana, carriedAskers: [eli.asker] }],
      OWNER,
      all(PASSED_ON)
    ]
  ])('is of whoever asked: %s', async (_who, opens, chat, expected) => {
    expect(await row(opens, chat)).toEqual(expected)
  })

  it.each<[string, Body, Body | undefined, BotRequestAsker, string[]]>([
    [
      'owner at the computer, in the owner’s chat',
      atComputer,
      undefined,
      OWNER,
      ['owner ++', ...ofOwner]
    ],
    [
      'owner at the computer, in Dana’s chat',
      atComputer,
      undefined,
      DANA,
      ['owner ++', ...ofOwner]
    ],
    [
      'owner on their phone, in the owner’s chat',
      ownPhone,
      undefined,
      OWNER,
      ['owner ++', ...ofOwner]
    ],
    [
      'owner on their phone, in Dana’s chat',
      ownPhone,
      undefined,
      DANA,
      ['owner ++', ...all(NOBODY)]
    ],
    [
      'owner on an unplaced device, in the owner’s chat',
      unplaced,
      undefined,
      OWNER,
      ['owner ++', ...all(UNSAID)]
    ],
    [
      'owner on an unplaced device, in Dana’s chat',
      unplaced,
      undefined,
      DANA,
      ['owner ++', ...all(NOBODY)]
    ],
    [
      'device of another account, in the owner’s chat',
      otherAccount,
      undefined,
      OWNER,
      ['owner ++', ...all(NOBODY)]
    ],
    [
      'device of another account, in Dana’s chat',
      otherAccount,
      undefined,
      DANA,
      ['owner ++', ...all(NOBODY)]
    ],
    ['owner in Slack, in the owner’s chat', inSlack, undefined, OWNER, ['owner ++', ...ofOwner]],
    ['owner in Slack, in Dana’s chat', inSlack, undefined, DANA, ['owner ++', ...ofOwner]],
    ['Dana, in the owner’s chat', dana, undefined, OWNER, ['Dana -+', ...ofDana]],
    ['Dana, in Dana’s chat', dana, undefined, DANA, ['Dana -+', ...ofDana]],
    [
      'a teammate from their Orca, in the owner’s chat',
      teammate,
      undefined,
      OWNER,
      ['Sol --', ...ofSol]
    ],
    ['the owner, Dana adds to it', atComputer, dana, OWNER, ['Dana* -+', ...all(PASSED_ON)]],
    ['Dana, the owner adds to it', dana, atComputer, OWNER, ['Dana -+', ...ofDana]],
    ['Dana, Eli adds to it', dana, eli, OWNER, ['Dana* -+', ...all(PASSED_ON)]]
  ])('is of whoever a helper works for: %s', async (_who, starts, added, chat, expected) => {
    chatIs(chat)
    turns([starts])
    const report = await helper(added)
    const own = await cell(WORKER)
    turns([atComputer], [report])
    expect([own, await cell(), ...(await row([report], chat)).slice(1)]).toEqual(expected)
  })

  /** What each thing that takes work into another turn makes of it. `older`: as saved before the mark. */
  const carriers = async (opens: readonly Body[], chat: BotRequestAsker, older = false) => {
    const cells: string[] = []
    const { db } = mail.db
    const age = () => {
      if (older) {
        db.prepare(`UPDATE bot_requests SET record = replace(record, ',"asked":true', '')`).run()
      }
    }
    // The owner comments unasked: at once, after Dana wrote, and after the owner wrote.
    for (const since of [[], [[dana]], [[atComputer]]]) {
      chatIs(chat)
      turns(opens)
      const workIsFor = older ? undefined : await startedWorkIsFor(mail.runtime, RANGER_THREAD)
      items.ownerComment(card(workIsFor), 'Go on', { kind: 'owner' })
      turns(opens, ...since, [await cardsTurn()])
      cells.push(await cell())
    }
    // Another assistant is asked, and its answer comes back after Dana wrote.
    chatIs(chat)
    turns(opens)
    const { message: request } = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      type: 'question'
    })
    age()
    const asked = {
      from: {
        sessionId: RANGER_THREAD,
        orchestration: { message: 'mail-notice', messages: [{ messageId: request.id }] }
      }
    }
    journals[DOCS_CHAT] = [
      message('d', asked),
      message('dt', { kind: 'turn', turnId: 'd', state: 'running', userItemId: 'd' })
    ]
    cells.push(await cell(DOCS_CHAT, 'docs'))
    await mail.reply(DOCS_CHAT, { id: request.id, body: 'Done' })
    const answer = mail.db.inbox
      .getUnreadMessages(`orca_session_id:${RANGER_THREAD}`)
      .find(({ payload }) => payload?.includes(request.id))!
    turns(opens, [dana], [mailOf([{ messageId: answer.id }])])
    cells.push(await cell())
    return cells
  }

  it.each<[string, readonly Body[], BotRequestAsker, string[], string[]]>([
    [
      'owner at the computer, in the owner’s chat',
      [atComputer],
      OWNER,
      all(OWNERS),
      [OWNERS, NOBODY, OWNERS, OWNERS, OWNERS]
    ],
    [
      'owner at the computer, in Dana’s chat',
      [atComputer],
      DANA,
      [OWNERS, OWNERS, OWNERS, NOBODY, OWNERS],
      [NOBODY, NOBODY, NOBODY, NOBODY, OWNERS]
    ],
    [
      'owner on their phone, in the owner’s chat',
      [ownPhone],
      OWNER,
      all(OWNERS),
      [OWNERS, NOBODY, OWNERS, OWNERS, OWNERS]
    ],
    ['owner on their phone, in Dana’s chat', [ownPhone], DANA, all(NOBODY), all(NOBODY)],
    [
      'owner on an unplaced device, in the owner’s chat',
      [unplaced],
      OWNER,
      all(UNSAID),
      [UNSAID, NOBODY, OWNERS, UNSAID, UNSAID]
    ],
    ['owner on an unplaced device, in Dana’s chat', [unplaced], DANA, all(NOBODY), all(NOBODY)],
    [
      'device of another account, in the owner’s chat',
      [otherAccount],
      OWNER,
      all(NOBODY),
      [NOBODY, NOBODY, OWNERS, NOBODY, NOBODY]
    ],
    ['device of another account, in Dana’s chat', [otherAccount], DANA, all(NOBODY), all(NOBODY)],
    [
      'owner in Slack, in the owner’s chat',
      [inSlack],
      OWNER,
      all(OWNERS),
      [OWNERS, NOBODY, OWNERS, OWNERS, OWNERS]
    ],
    [
      'owner in Slack, in Dana’s chat',
      [inSlack],
      DANA,
      [OWNERS, OWNERS, OWNERS, NOBODY, OWNERS],
      [NOBODY, NOBODY, NOBODY, NOBODY, OWNERS]
    ],
    [
      'Dana, in the owner’s chat',
      [dana],
      OWNER,
      all(PASSED_ON),
      [NOBODY, NOBODY, OWNERS, NOBODY, NOBODY]
    ],
    ['Dana, in Dana’s chat', [dana], DANA, all(PASSED_ON), all(NOBODY)],
    [
      'a teammate from their Orca, in the owner’s chat',
      [teammate],
      OWNER,
      all('Sol* -- nobody'),
      [NOBODY, NOBODY, OWNERS, NOBODY, NOBODY]
    ],
    [
      'Dana joins the owner',
      [atComputer, dana],
      OWNER,
      [OWNERS, OWNERS, OWNERS, NOBODY, OWNERS],
      [NOBODY, NOBODY, OWNERS, NOBODY, OWNERS]
    ],
    [
      'the owner joins Dana',
      [dana, atComputer],
      OWNER,
      all(PASSED_ON),
      [NOBODY, NOBODY, OWNERS, NOBODY, NOBODY]
    ],
    [
      'Eli joins Dana',
      [dana, eli],
      OWNER,
      all(PASSED_ON),
      [NOBODY, NOBODY, OWNERS, NOBODY, NOBODY]
    ],
    [
      'an automation made for Dana',
      [runOf(danas)],
      OWNER,
      all(PASSED_ON),
      [NOBODY, NOBODY, OWNERS, NOBODY, NOBODY]
    ],
    [
      'the owner’s automation, in Dana’s chat',
      [runOf(digest)],
      DANA,
      all(OWNERS),
      [OWNERS, NOBODY, NOBODY, OWNERS, OWNERS]
    ]
  ])('stays of whoever asked, whatever carries it: %s', async (_who, opens, chat, now, before) => {
    expect(await carriers(opens, chat)).toEqual(now)
    expect(await carriers(opens, chat, true)).toEqual(before)
  })

  // Mail for a chat that coordinates a Run goes to that Run, not to the chat's own address.
  it.each(
    [RANGER_THREAD, DOCS_CHAT].flatMap((first) => [
      { who: 'the owner, in Dana’s chat', opens: atComputer, chat: DANA, of: OWNERS, first },
      { who: 'Dana, in the owner’s chat', opens: dana, chat: OWNER, of: PASSED_ON, first },
      { who: 'a teammate', opens: teammate, chat: OWNER, of: 'Sol* -- nobody', first }
    ])
  )('keeps an answer and Orca’s own word of a request with $who', async (row) => {
    const { opens, chat, of, first } = row
    chatIs(chat)
    const back = async (sends: (request: MessageRow) => unknown): Promise<string> => {
      turns([opens])
      const { message: sentMail } = await mail.sent(RANGER_THREAD, {
        to: 'bot:Docs',
        type: 'question',
        subject: `Ask ${rows().length}`
      })
      const before = new Set(rows().map(({ id }) => id))
      await sends(mail.db.inbox.getMessageById(sentMail.id)!)
      const came = rows().filter(({ id }) => !before.has(id))
      expect(came).toHaveLength(1)
      turns([opens], [dana], [mailOf([{ messageId: came[0]!.id }])])
      return `${came[0]!.to_handle.split(':')[0]}: ${await cell()}`
    }
    const rows = () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these two columns are text.
      mail.db.db.prepare('SELECT id, to_handle FROM messages').all() as {
        id: string
        to_handle: string
      }[]
    const answered = (request: MessageRow) =>
      mail.reply(DOCS_CHAT, { id: request.id, body: 'Done' })
    const told =
      (outcome: BotRequestOutcome, why: Parameters<typeof tellSender>[4]) =>
      (request: MessageRow) =>
        tellSender(mail.runtime, mail.db, request, outcome, why)
    const coordinates = (chatId: string) =>
      mail.db.runs.createRun({
        objective: 'A run',
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: caller(chatId).orcaSessionId
      })
    const direct = await back(answered)
    coordinates(first)
    const one = await back(answered)
    coordinates(first === DOCS_CHAT ? RANGER_THREAD : DOCS_CHAT)
    const both = await back(answered)
    const chatsOwn = `orca_session_id: ${of}`
    expect([direct, one, both]).toEqual([
      chatsOwn,
      first === DOCS_CHAT ? chatsOwn : `run: ${of}`,
      `run: ${of}`
    ])

    for (const notice of [
      told('unanswered', 'ended'),
      told('dropped', 'deleted'),
      told('unanswered', 'failed'),
      (request: MessageRow) => tellSenderHeld(mail.runtime, mail.db, request),
      (request: MessageRow) => {
        const attempt = { sessionId: DOCS_CHAT, operationId: 'o1' }
        mail.db.db
          .prepare('INSERT INTO structured_mail_sends VALUES (?, ?, ?, ?, 1)')
          .run(request.to_handle, request.id, attempt.sessionId, attempt.operationId)
        tellSenderNotStarted(mail.runtime, mail.db, request, attempt, { card: false })
      }
    ]) {
      expect(await back(notice)).toBe(`run: ${of}`)
    }
  })

  it('takes no sender’s word for which request a mail is about', async () => {
    chatIs(OWNER)
    turns([atComputer])
    const { message: request } = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      type: 'question'
    })
    const payload = JSON.stringify({
      aboutRequest: request.id,
      requestId: request.id,
      botAnswer: {}
    })
    const posed = mail.db.messages.insertMessage({
      from: `orca_session_id:${DOCS_CHAT}`,
      to: `orca_session_id:${RANGER_THREAD}`,
      subject: 'Re',
      payload
    })
    expect(workerMailIsFor(mail.db, posed.id)).toBeNull()
  })

  it('marks Dana’s own once others had a part in a change of it, until Dana alone words it anew', async () => {
    const edit = (from: string, bot: AutomationBotTarget, updates: AutomationUpdateInput) =>
      editedFor({ runtime: mail.runtime }, from, { bot, prompt: 'Old' }, updates)
    const theirs = here(danas)
    const marked = { ...theirs, isFor: { ...here(DANA), relayed: true as const } }
    chatIs(OWNER)
    turns([dana, eli])
    for (const updates of [{ prompt: 'New' }, { on: [] }]) {
      expect((await edit(RANGER_THREAD, theirs, updates)).bot?.isFor).toMatchObject(marked.isFor)
    }
    expect(await edit(RANGER_THREAD, theirs, { enabled: false })).toEqual({})
    turns([dana])
    await helper(eli)
    expect((await edit(WORKER, theirs, { prompt: 'New' })).bot?.isFor).toMatchObject(marked.isFor)
    turns([dana])
    const { isFor } = (await edit(RANGER_THREAD, marked, { prompt: 'New' })).bot!
    expect(isFor).toMatchObject({ userId: 'U_DANA' })
    expect(isFor).not.toHaveProperty('relayed')
    expect(await edit(RANGER_THREAD, marked, { prompt: 'Old', on: [] })).toEqual({})
  })

  it('knows the one request a turn’s work answers', async () => {
    chatIs(DANA)
    const thread = { source: app, externalId: `${account}:C1:1712.1:UBOT` }
    const stamp = {
      connectorDelivery: { account: 'a', conversation: thread, deliveryId: 'dana-asked' }
    }
    const opens = { ...dana, ...stamp }
    const answers = async (...turn: Body[]) => {
      turns([inSlack], turn)
      const [opener] = here(turn).map((body) => message('m', body).body)
      const people = await startedWorkIsFor(mail.runtime, RANGER_THREAD, true)
      return askersDeliveryId(opener, thread, people!) ?? null
    }
    expect(await answers(opens)).toBe('dana-asked')
    expect(await answers(opens, dana)).toBe('dana-asked')
    for (const joins of [inSlack, eli, atComputer, unplaced]) {
      expect(await answers(opens, joins)).toBeNull()
    }
    expect(await answers({ ...opens, carriedAskers: [eli.asker] })).toBeNull()
    expect(await answers({ ...stamp, ...atComputer })).toBeNull()
    // Another assistant passed it on for Dana alone.
    const via = { userId: 'UDOCS', name: 'Docs' }
    const passed = { ...stamp, asker: { ...dana.asker, via } }
    expect(await answers(passed)).toBe('dana-asked')
    expect(await answers(passed, eli)).toBeNull()
    // A teammate with full access, in the owner's chat.
    chatIs(OWNER)
    vi.spyOn(mail.runtime.parts.bots.records.shareRoles, 'accessOf').mockReturnValue('full')
    const sol = { ...stamp, ...fullSol }
    expect(await answers(sol)).toBe('dana-asked')
    expect(await answers(sol, fullSol)).toBe('dana-asked')
    for (const joins of [inSlack, atComputer, dana]) {
      expect(await answers(sol, joins)).toBeNull()
    }
    // A report keeps the id of the one person's request its worker was started for.
    const body: AgentJournalItemBody = {
      kind: 'message',
      role: 'user',
      blocks: [],
      connectorClaim: {
        cutTurnId: 'p0',
        cutKind: 'restart',
        origin: [stamp.connectorDelivery]
      }
    }
    expect(askersDeliveryId(body, thread, [DANA])).toBe('dana-asked')
    expect(askersDeliveryId(body, thread, [DANA, OWNER])).toBeUndefined()
    expect(askersDeliveryId(body, thread, [])).toBeUndefined()
  })

  it('goes on after a restart with a reworded message as nobody’s request', async () => {
    chatIs(DANA)
    const thread = { source: app, externalId: `${account}:C1:1712.1:UBOT` }
    const asked = { account: 'a', conversation: thread, deliveryId: 'dana-asked' }
    const goesOn = {
      origin: 'restart-continuation',
      connectorClaim: { cutTurnId: 'p0', cutKind: 'restart', origin: [asked] }
    }
    const answers = async (request: Body) => {
      turns([{ ...request, connectorDelivery: asked }], [goesOn])
      const people = await startedWorkIsFor(mail.runtime, RANGER_THREAD, true)
      return askersDeliveryId(message('m', goesOn).body, thread, people!)
    }
    expect(await answers(dana)).toBe('dana-asked')
    expect(await answers(atComputer)).toBeUndefined()
    expect(await answers(teammate)).toBeUndefined()
  })

  it('takes a teammate with full access and their own worker’s report for one person', async () => {
    chatIs(OWNER)
    vi.spyOn(mail.runtime.parts.bots.records.shareRoles, 'accessOf').mockReturnValue('full')
    turns([fullSol])
    const done = await helper()
    for (const [joins, alone] of [
      [fullSol, true],
      [inSlack, false],
      [dana, false]
    ] as const) {
      turns([fullSol], [done, joins])
      const [one] = (await startedWorkIsFor(mail.runtime, RANGER_THREAD, true))!
      expect(one?.withOthers ?? false).toBe(!alone)
    }
  })

  const passedOnDana = { asker: { ...dana.asker, via: { userId: 'UDOCS', name: 'Docs' } } }
  const kept: [string, BotRequestAsker, Body, Body, boolean][] = [
    ['who asked', DANA, dana, dana, true],
    ['another person', DANA, dana, eli, false],
    ['the owner', DANA, dana, inSlack, false],
    ['the owner at the computer', DANA, dana, atComputer, false],
    ['the owner, who asked in an app', OWNER, inSlack, atComputer, true],
    ['who asked through another assistant', DANA, passedOnDana, passedOnDana, true],
    ['a teammate with full access, who asked', OWNER, fullSol, fullSol, true],
    ['who asked, their login linked since', DANA, dana, linkedDana, true],
    ['the owner, for that teammate', OWNER, fullSol, atComputer, false]
  ]
  it.each(kept)(
    'a report answers a request only while its asker alone writes: %s',
    async (_, chat, asks, by, keeps) => {
      vi.spyOn(mail.runtime.parts.bots.records.shareRoles, 'accessOf').mockReturnValue('full')
      chatIs(chat)
      turns([asks])
      await helper()
      mail.db.db.prepare("UPDATE dispatch_contexts SET creator_answer_delivery_id = 'asked'").run()
      turns([by])
      const to = `orca_session_id:${WORKER}`
      await mail.send(RANGER_THREAD, { to, subject: 'And the map' })
      const worker = mail.db.dispatchLookup.getActiveDispatchForIdentity(to)!
      expect(worker.creator_answer_delivery_id).toBe(keeps ? 'asked' : null)
    }
  )

  it.each(kept)('and only while they go on with it: %s', async (_, chat, asks, by, keeps) => {
    vi.spyOn(mail.runtime.parts.bots.records.shareRoles, 'accessOf').mockReturnValue('full')
    chatIs(chat)
    turns([asks])
    await helper()
    mail.db.db
      .prepare(
        `UPDATE dispatch_contexts SET status = 'completed', creator_turn_source = 'connector',
          creator_answer_delivery_id = 'asked'`
      )
      .run()
    const done = mail.db.dispatchLookup.getLatestDispatchForTerminal(`orca_session_id:${WORKER}`)!
    turns([by])
    const startedFor = await startedWorkIsFor(mail.runtime, RANGER_THREAD, true)
    const next = mail.db.workerStarts.createStartingWorkerDispatch({
      creator: {
        kind: 'session',
        orcaSessionId: caller(RANGER_THREAD).orcaSessionId!,
        ...(startedFor ? { startedFor } : {})
      },
      maxDepth: 5,
      taskSpec: 'and the map',
      taskRunId: done.run_id,
      followUpOf: done.id,
      startOptions: {}
    })
    const { id } = next.dispatch
    expect(mail.db.dispatches.getDispatchContextById(id)?.creator_answer_delivery_id).toBe(
      keeps ? 'asked' : null
    )
  })
})

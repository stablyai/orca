// Whose work a turn is: whoever asked for it. An answer, a comment or the chat's own people never make it
// anybody else's; where one who asked may only ask, it keeps to their limits.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type { AutomationUpdateInput } from '#shared/automations/automation-definition'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { whomReadIsFor } from '../../../../../bots/turns/bot-read-for'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { editedFor, withWhomItIsFor } from '../../automations/runs-in-caller-chat'
import { sendBotItemMail } from '../../bots/items/items-mail'
import { BOT_ITEMS_WRITE_METHODS } from '../../bots/items/write-methods'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import {
  askedBy,
  caller,
  journals,
  memoryBotItemsRemote,
  message,
  RANGER_THREAD,
  serveLiveChats,
  setupBotMail,
  WORKER
} from './bot-recipient.test-fixture'

vi.mock(
  '../../../../../bots/chats/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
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
const inSlack = askedBy('U_OWNER', 'Maya', 'owner')
const dana = askedBy('U_DANA', 'Dana')
const eli = askedBy('U_ELI', 'Eli')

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

const WAYS = ['plain', 'owner answers', 'Dana answers', 'since', 'and a comment'] as const

describe('whose work a turn is', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>
  let items: BotItemsStore
  let mailedTo: number

  beforeEach(() => {
    mail = setupBotMail(harness)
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
    journals[RANGER_THREAD] = all.flatMap(([opens, ...joins], at) => [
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
    mail.db.botConversationActsFor.recordBotConversationActsFor(RANGER_THREAD, { actsFor: [asker] })
  }
  const card = () =>
    items.add(
      {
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
  const cell = async (from = RANGER_THREAD) => {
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
    const { isFor } = await withWhomItIsFor({ runtime: mail.runtime }, from, digest)
    const saved = `${nameOf(isFor)} ${await may(digest)}${await may(danas)}`
    if (from !== RANGER_THREAD) {
      return saved
    }
    const { turnFor, person } = await whomReadIsFor(mail.runtime, 'ranger', from, from)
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
        const person = way === 'Dana answers' && { accountId: 'slack:U_DANA', name: 'Dana' }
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

  it('marks Dana’s own once others had a part in a change of it, until Dana alone words it anew', async () => {
    const edit = (from: string, bot: AutomationBotTarget, updates: AutomationUpdateInput) =>
      editedFor({ runtime: mail.runtime }, from, { bot, prompt: 'Old' }, updates)
    const marked = { ...danas, isFor: { ...DANA, relayed: true as const } }
    chatIs(OWNER)
    turns([dana, eli])
    for (const updates of [{ prompt: 'New' }, { on: [] }]) {
      expect((await edit(RANGER_THREAD, danas, updates)).bot?.isFor).toMatchObject(marked.isFor)
    }
    expect(await edit(RANGER_THREAD, danas, { enabled: false })).toEqual({})
    turns([dana])
    await helper(eli)
    expect((await edit(WORKER, danas, { prompt: 'New' })).bot?.isFor).toMatchObject(marked.isFor)
    turns([dana])
    const { isFor } = (await edit(RANGER_THREAD, marked, { prompt: 'New' })).bot!
    expect(isFor).toMatchObject({ userId: 'U_DANA' })
    expect(isFor).not.toHaveProperty('relayed')
    expect(await edit(RANGER_THREAD, marked, { prompt: 'Old', on: [] })).toEqual({})
  })
})

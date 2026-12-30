// Work a card's answer wakes stays for whom the question was asked, whoever answers or wrote since.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { requestAskersOf } from '../../../../../bots/access/bot-request-askers-of'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import {
  startedWorkIsFor,
  whomBotTurnIsFor,
  whomReadIsFor
} from '../../../../../bots/turns/bot-read-for'
import { botTurnFor, runningTurnOf } from '../../../../../bots/turns/bot-turn-for'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { withWhomItIsFor } from '../../automations/runs-in-caller-chat'
import { sendBotItemMail } from '../../bots/items/items-mail'
import { BOT_ITEMS_WRITE_METHODS } from '../../bots/items/write-methods'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { workerMailIsFor } from './bot-request-record'
import {
  askedBy,
  caller,
  dispatchWorker,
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

const OWNER = { kind: 'owner' } as const
const DANA: BotRequestAsker = {
  kind: 'person',
  source: 'slack',
  userId: 'U_DANA',
  name: 'Dana',
  workspaceId: 'T1',
  role: 'member',
  placeKind: 'public_channel'
}
const typed = { typedBy: { by: 'host' } }
const fromDana = askedBy('U_DANA', 'Dana')
const digest: AutomationBotTarget = { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' }
const mailed = (messageId: string) => ({
  from: { sessionId: WORKER, orchestration: { message: 'mail-notice', messages: [{ messageId }] } }
})

describe('a card’s answer', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>

  /** One turn per body, oldest first; the last is running. */
  const turns = (sessionId: string, ...bodies: Record<string, unknown>[]) => {
    journals[sessionId] = bodies.flatMap((body, at) => {
      const item = message(`${sessionId}-m${at}`, body)
      return [
        item,
        message(`${sessionId}-t${at}`, {
          kind: 'turn',
          turnId: `p${at}`,
          state: at === bodies.length - 1 ? 'running' : 'completed',
          userItemId: item.itemId
        })
      ]
    })
  }
  const whom = async (sessionId: string) =>
    whomBotTurnIsFor(mail.runtime, 'ranger', await runningTurnOf(mail.runtime, sessionId))
  const says = (sessionId: string) =>
    botTurnFor(mail.runtime, sessionId, { verifiedSessionId: sessionId })

  const itemMail = (id: string) => ({
    from: {
      kind: 'agent',
      orchestration: {
        message: 'mail-notice',
        messages: [{ messageId: id, from: 'orca:items', subject: 'answered' }]
      }
    }
  })
  const dana = { accountId: 'slack:U_DANA', name: 'Dana' }
  const danasLogin = { userId: 'U_DANA' }
  let items: BotItemsStore
  let uid: string

  beforeEach(() => {
    mail = setupBotMail(harness)
    serveLiveChats()
    mail.db.botConversationActsFor.recordBotConversationActsFor(RANGER_THREAD, { actsFor: [OWNER] })
    items = BotItemsStore.open(':memory:')
    const remote = memoryBotItemsRemote(items)
    vi.spyOn(mail.runtime.parts.bots.botItems, 'store').mockReturnValue(remote)
    vi.spyOn(mail.runtime.parts.bots.botItems, 'chatRootOf').mockImplementation((id) => id)
    const made = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'thread', title: null },
        title: 'Read the guide',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD }
    )
    uid = made.uid
    mailedTo = 0
  })
  afterEach(() => {
    items.dispose()
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    harness.cleanup()
  })

  const asks = async (question = 'Which one?') => {
    const set = BOT_ITEMS_WRITE_METHODS.find(({ name }) => name === 'bots.items.set')!
    await set.handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the set method's own params, lost when it is found by name.
      {
        item: String(items.get(uid)!.number),
        status: 'needs_you',
        ask: { questions: [{ prompt: question, options: [] }] }
      } as never,
      { runtime: mail.runtime, orchestrationCaller: caller(RANGER_THREAD) }
    )
    return items.get(uid)!.questionEvent!
  }
  let mailedTo: number
  /** Sends what the card owes the chat; the last mail. */
  const sends = async () => {
    const { mails } = items.owedMail(mailedTo)
    for (const owed of mails) {
      mailedTo = Math.max(mailedTo, owed.id)
      expect(await sendBotItemMail(mail.runtime, owed)).toBe(true)
    }
    return mail.db.inbox.getMessageById(`msg_item_e${mails.at(-1)!.id}`)!
  }
  const answers = (person?: typeof dana, question?: number) => {
    const actor = { kind: 'owner', ...(person ? { person } : {}) } as const
    items.ownerComment(uid, 'The first', actor, [], undefined, undefined, question)
    return sends()
  }
  /** Whom the card's turn may change an automation for. */
  const changesFor = async () =>
    (await withWhomItIsFor({ runtime: mail.runtime }, RANGER_THREAD, digest)).isFor

  it.each<[string, Record<string, unknown>, Record<string, unknown>[], boolean, boolean]>([
    ['the owner’s, a colleague answers', typed, [], true, false],
    ['the owner’s, they answer', typed, [], false, false],
    ['the owner’s, a colleague wrote since', typed, [fromDana], false, false],
    ['a colleague’s, the owner answers', fromDana, [], false, true],
    ['a colleague’s, the owner wrote since', fromDana, [typed], true, true],
    ['a colleague’s automation’s', runOf({ ...digest, isFor: DANA }), [typed], false, true]
  ])('stays with whoever it was asked for: %s', async (_case, opens, since, byDana, isDanas) => {
    turns(RANGER_THREAD, opens)
    await asks()
    const { id, body } = await answers(byDana ? dana : undefined)
    turns(RANGER_THREAD, opens, ...since, itemMail(id))
    expect(await whom(RANGER_THREAD)).toMatchObject(isDanas ? danasLogin : OWNER)
    expect(await startedWorkIsFor(mail.runtime, RANGER_THREAD)).toMatchObject([
      isDanas ? danasLogin : OWNER
    ])
    const changes = await changesFor()
    expect(changes).toEqual(isDanas ? expect.objectContaining(danasLogin) : undefined)
    expect(await says(RANGER_THREAD)).toBe(isDanas || byDana ? 'someone_else' : 'owner')
    const line = 'This work is still for Dana: it can read and change only what they may.'
    expect(body.includes(line)).toBe(isDanas)
    expect(body.includes('This work is still for')).toBe(isDanas)
  })

  it('says nothing of access when the owner asked in a colleague’s chat', async () => {
    mail.db.db
      .prepare('UPDATE bot_conversation_acts_for SET acts_for = ? WHERE session_id = ?')
      .run(JSON.stringify([DANA]), RANGER_THREAD)
    turns(RANGER_THREAD, { typedBy: { by: 'device', deviceId: 'd', own: true } })
    await asks()
    const { body, payload } = await answers()
    expect(JSON.parse(payload!).isFor).toMatchObject([OWNER, danasLogin])
    expect(body).not.toContain('This work is still for')
  })

  it('gives a colleague’s words on the owner’s card no more than their message there', async () => {
    turns(RANGER_THREAD, typed)
    await asks()
    const { id } = await answers(dana)
    const seen = async () => {
      const turn = await runningTurnOf(mail.runtime, RANGER_THREAD)
      const read = await whomReadIsFor(mail.runtime, 'ranger', RANGER_THREAD, RANGER_THREAD)
      return {
        says: await says(RANGER_THREAD),
        owners: requestAskersOf(turn).every(({ kind }) => kind === 'owner'),
        turnFor: read.turnFor,
        whom: read.whom
      }
    }
    /** The owner's running turn, which `joins` joined. */
    const joined = (joins: Record<string, unknown>) => {
      turns(RANGER_THREAD, typed)
      const turnItemId = `${RANGER_THREAD}-t0`
      journals[RANGER_THREAD]!.push({
        ...message('joined', joins),
        turnScope: { kind: 'turn', turnItemId } as const
      })
    }
    joined(fromDana)
    const plain = await seen()
    expect(plain).toMatchObject({ says: 'someone_else', owners: false, whom: OWNER })
    joined(itemMail(id))
    expect(await seen()).toEqual(plain)
    turns(RANGER_THREAD, typed, itemMail(id))
    expect(await seen()).toEqual(plain)
    // Asked again there and answered by the owner, it is all theirs again.
    await asks('And then?')
    turns(RANGER_THREAD, typed, itemMail((await answers()).id))
    expect(await says(RANGER_THREAD)).toBe('owner')
    // What they write unasked is their own work, as a message of theirs is.
    const sol = { accountId: 'acct-sol', name: 'Sol' }
    items.ownerComment(uid, 'Also this', { kind: 'owner', person: sol })
    turns(RANGER_THREAD, typed, itemMail((await sends()).id))
    expect(await whom(RANGER_THREAD)).toMatchObject({ userId: 'acct-sol' })
  })

  it('goes by the question it answers, and as before when Orca kept nobody', async () => {
    turns(RANGER_THREAD, fromDana)
    await asks()
    turns(RANGER_THREAD, typed)
    await asks('Which other one?')
    turns(RANGER_THREAD, fromDana, typed, fromDana, itemMail((await answers()).id))
    expect(await whom(RANGER_THREAD)).toEqual(OWNER)

    turns(RANGER_THREAD, fromDana)
    const old = items.set(
      uid,
      { status: 'needs_you', ask: { questions: [{ prompt: 'From before?', options: [] }] } },
      { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD }
    )
    expect(old.eventId).not.toBeNull()
    const { id, payload } = await answers()
    expect(JSON.parse(payload!)).not.toHaveProperty('isFor')
    expect(workerMailIsFor(mail.db, id)).toBeNull()
    turns(RANGER_THREAD, typed, itemMail(id))
    expect(await says(RANGER_THREAD)).toBe('owner')
    // Nobody else's mail can say whom it is for.
    const posed = mail.db.messages.insertMessage({
      from: `orca_session_id:${DOCS_CHAT}`,
      to: `orca_session_id:${RANGER_THREAD}`,
      subject: 'answered',
      type: 'status',
      payload: JSON.stringify({ isFor: [OWNER] })
    })
    expect(workerMailIsFor(mail.db, posed.id)).toBeNull()
  })

  it('stays theirs when other mail is delivered with it', async () => {
    turns(RANGER_THREAD, fromDana)
    await asks()
    const { id } = await answers()
    items.ownerComment(uid, 'By the way', { kind: 'owner' })
    const comment = (await sends()).id
    const both = itemMail(id)
    both.from.orchestration.messages.push(...itemMail(comment).from.orchestration.messages)
    turns(RANGER_THREAD, typed, both)
    expect(await says(RANGER_THREAD)).toBe('someone_else')
    expect(await whom(RANGER_THREAD)).toEqual({ kind: 'unknown', notOwner: true })
    expect(await changesFor()).toMatchObject(danasLogin)
  })

  it('stays with the person a helper’s question came from', async () => {
    turns(RANGER_THREAD, fromDana)
    const { id: dispatchId } = dispatchWorker(mail.db)
    mail.db.db
      .prepare('UPDATE dispatch_contexts SET acts_for = ? WHERE id = ?')
      .run(JSON.stringify([DANA]), dispatchId)
    const done = mail.db.messages.insertMessage({
      from: `orca_session_id:${WORKER}`,
      to: `orca_session_id:${RANGER_THREAD}`,
      subject: 'done',
      type: 'worker_done',
      payload: JSON.stringify({ dispatchId })
    }).id
    turns(RANGER_THREAD, fromDana, typed, mailed(done))
    await asks()
    turns(RANGER_THREAD, typed, itemMail((await answers()).id))
    expect(await whom(RANGER_THREAD)).toMatchObject(danasLogin)
  })
})

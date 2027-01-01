// Work a card's answer wakes stays for whom the question was asked, whoever answers or wrote since.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { requestAskersOf } from '../../../../../bots/access/bot-request-askers-of'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import {
  startedWorkIsFor,
  whomBotTurnIsFor,
  whomReadIsFor
} from '../../../../../bots/turns/bot-read-for'
import { botTurnFor, runningTurnOf, turnsWorkIsFor } from '../../../../../bots/turns/bot-turn-for'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { registerLocalChatActions } from '../../../../../local-connectors/chat-actions'
import { hearingNotes } from '../../automations/automation-trigger-omissions'
import { withWhomItIsFor } from '../../automations/runs-in-caller-chat'
import { sendBotItemMail } from '../../bots/items/items-mail'
import { BOT_ITEMS_WRITE_METHODS } from '../../bots/items/write-methods'
import { CONNECTOR_ACT_METHOD } from '../../connectors/connector-act'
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

const postConnectorAction = vi.hoisted(() => vi.fn())
vi.mock('../../../../../connector-cloud/connector-actions', () => ({ postConnectorAction }))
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
const mailed = (...ids: string[]) => ({
  from: {
    sessionId: WORKER,
    orchestration: { message: 'mail-notice', messages: ids.map((messageId) => ({ messageId })) }
  }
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
    const line = 'This work is still for Dana: it can never read or change more than they may.'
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
    expect(workerMailIsFor(mail.db, id)).toEqual([])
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

  it('stays theirs when the owner’s comment is delivered with it', async () => {
    turns(RANGER_THREAD, fromDana)
    await asks()
    const { id } = await answers()
    items.ownerComment(uid, 'By the way', { kind: 'owner' })
    const comment = (await sends()).id
    const both = itemMail(id)
    both.from.orchestration.messages.push(...itemMail(comment).from.orchestration.messages)
    turns(RANGER_THREAD, typed, both)
    expect(await says(RANGER_THREAD)).toBe('someone_else')
    expect(await whom(RANGER_THREAD)).toMatchObject({ userId: 'U_DANA', relayed: true })
    expect(await changesFor()).toMatchObject(danasLogin)
  })

  const reportFor = (person: BotRequestAsker, to: string) => {
    const { id: dispatchId } = dispatchWorker(mail.db)
    mail.db.db
      .prepare('UPDATE dispatch_contexts SET acts_for = ? WHERE id = ?')
      .run(JSON.stringify([person]), dispatchId)
    return mail.db.messages.insertMessage({
      from: `orca_session_id:${WORKER}`,
      to,
      subject: 'done',
      type: 'worker_done',
      payload: JSON.stringify({ dispatchId })
    }).id
  }
  const goesOn = { origin: 'restart-continuation' }
  it.each([
    ['in one delivery with the owner’s request', 'follow-up'],
    ['into a turn the owner typed', 'follow-up'],
    ['into a turn the owner typed', 'question'],
    ['into a turn the owner’s request opened', 'question'],
    ['into one that goes on with the owner’s', 'follow-up'],
    ['into one that goes on with the owner’s', 'question'],
    ['into one that goes on after a report for the owner', 'follow-up'],
    ['into one that goes on after a report for the owner', 'question'],
    ['into one that goes on twice with the owner’s', 'follow-up'],
    ['into one that goes on twice with the owner’s', 'question'],
    ['into one that goes on twice after a report for the owner', 'question'],
    ['into one that goes on after a report alone', 'question'],
    ['into one that goes on after a report alone', 'follow-up']
  ])('never acts for the owner alone once a teammate’s mail came %s: %s', async (how, kind) => {
    mail.db.botConversationActsFor.recordBotConversationActsFor(DOCS_CHAT, { actsFor: [OWNER] })
    const askDocs = async (from: Record<string, unknown>, body: string) => {
      turns(RANGER_THREAD, from)
      return (await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'question', body })).message.id
    }
    const to = `orca_session_id:${DOCS_CHAT}`
    const dana = { name: 'Dana', role: 'member' } as const
    const person = {
      kind: 'person',
      source: 'orca',
      userId: 'acct_dana',
      workspaceId: null
    } as const
    const followUp = () =>
      mail.db.peerMail.insertPeerMailMessage({
        conversationId: 'peerconv_dddddddddddd',
        peerFingerprint: 'dana',
        remoteParty: 'bot:scout',
        teammateAsker: { ...person, ...dana, relayed: true },
        message: { id: 'msg_dddddddddddd', from: 'bot:scout', to, subject: 'Ship it too' }
      }).message!.id
    const danas = kind === 'question' ? await askDocs(fromDana, 'For Dana?') : followUp()
    if (how.startsWith('in one')) {
      turns(DOCS_CHAT, mailed(await askDocs(typed, 'For me?'), danas))
    } else {
      const before = how.includes('request')
        ? [mailed(await askDocs(typed, 'For me?'))]
        : [
            ...(how.includes('alone') ? [] : [typed]),
            ...(how.includes('report') ? [mailed(reportFor(OWNER, to))] : [])
          ]
      const opened = how.includes('goes on') ? [...before, goesOn] : before
      turns(DOCS_CHAT, ...opened, ...(how.includes('twice') ? [goesOn] : []))
      journals[DOCS_CHAT]!.push({
        ...message('joined', mailed(danas)),
        turnScope: { kind: 'turn', turnItemId: `${DOCS_CHAT}-t${opened.length - 1}` }
      })
    }
    expect(await says(DOCS_CHAT)).toBe('someone_else')
    const turn = await runningTurnOf(mail.runtime, DOCS_CHAT)
    // A request says itself whom it is for; what the opener starts stays theirs.
    const work = kind === 'question' ? [] : [turnsWorkIsFor(turn)]
    for (const people of [requestAskersOf(turn), turn.wrote, ...work]) {
      expect(people).toContainEqual(expect.objectContaining(dana))
    }
  })

  it('says why a refused read isn’t the person’s own, when it is saved and when it runs', async () => {
    const why =
      'No channel can be read for Dana here, not even one they are in: others wrote in the request, a card was answered, or another assistant passed it on. They can ask for it again in one message of their own.'
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an action reaches the cloud reading only these.
    const cloud = { cloudFeatures: () => new Set(['actions']), status: () => 'ready' } as never
    vi.spyOn(mail.runtime.parts.bots, 'getConnectorCloud').mockReturnValue(cloud)
    let refusal = 'not_reachable'
    postConnectorAction.mockImplementation(async () => ({
      ok: true,
      value: { ok: false, refusal, message: 'No.' }
    }))
    onTestFinished(
      registerLocalChatActions({
        source: 'lark',
        places: async () => [],
        capabilities: async () => null,
        resultPlaces: async () => ({ places: [], state: 'complete' as const }),
        resultPlace: async () => ({ ref: '', label: '', hasPerson: async () => false }),
        act: async (_input, { readIsFor }) => {
          await readIsFor()
          return { ok: false, refusal: 'not_reachable', message: 'No.' }
        }
      })
    )
    const read = async (ref: string) =>
      CONNECTOR_ACT_METHOD.handler(
        { sessionId: RANGER_THREAD, verb: 'read', ref, args: {} },
        { runtime: mail.runtime, orchestrationCaller: caller(RANGER_THREAD) }
      )
    const saved = async (bot: AutomationBotTarget) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the note reads only these fields.
      const automation = { id: 'auto-1', enabled: true, bot } as Automation
      const notes = await hearingNotes(
        { runtime: mail.runtime, caller: { kind: 'local-cli' } },
        automation
      )
      return notes.hearingNotes?.['auto-1']
    }
    const madeNow = () => withWhomItIsFor({ runtime: mail.runtime }, RANGER_THREAD, digest)
    turns(RANGER_THREAD, fromDana)
    const alone = await madeNow()
    await asks()
    turns(RANGER_THREAD, fromDana, itemMail((await answers(dana)).id))
    const afterCard = await madeNow()
    expect(await saved(alone)).toBeUndefined()
    expect(await saved(afterCard)).toBe(why)
    expect(await saved({ ...afterCard, runsIn: 'chat' })).toBeUndefined()
    const { replyTarget } = mail.runtime.parts.bots.getExternalConversationSeam()!
    const target = replyTarget('')
    for (const [made, inThread, message] of [
      [alone, false, 'No.'],
      [afterCard, false, `No. ${why}`],
      // There the app's own record says who asked.
      [afterCard, true, 'No.']
    ] as const) {
      const seam = { replyTarget: () => (inThread ? target : null) }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a read asks the seam only for its reply target.
      vi.mocked(mail.runtime.parts.bots.getExternalConversationSeam).mockReturnValue(seam as never)
      turns(RANGER_THREAD, runOf(made))
      refusal = 'not_reachable'
      // Whether or not there is such a channel.
      for (const ref of ['slack:T1:C1', 'slack:T1:C_NONE', 'lark:cli_1:oc_1']) {
        expect(await read(ref)).toMatchObject({ message })
      }
      // Other apps never read as the person, and a passing failure is no refusal.
      expect(await read('github:acme/docs#4')).toMatchObject({ message: 'No.' })
      refusal = 'unavailable'
      expect(await read('slack:T1:C1')).toMatchObject({ message: 'No.' })
    }
  })

  it('stays with the person a helper’s question came from', async () => {
    turns(RANGER_THREAD, fromDana)
    const done = reportFor(DANA, `orca_session_id:${RANGER_THREAD}`)
    turns(RANGER_THREAD, fromDana, typed, mailed(done))
    await asks()
    turns(RANGER_THREAD, typed, itemMail((await answers()).id))
    expect(await whom(RANGER_THREAD)).toMatchObject(danasLogin)
  })
})

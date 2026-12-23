// Topics in a Feishu/Lark direct message: each has its own chat, answered in that topic.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { askedInThread } from '../external-conversations/external-conversation-leave-eligibility'
import { installLocalThreadMute } from '../local-connectors/admission'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  APP_SCOUT,
  cleanupTopicHarness,
  createTopicHarness,
  historyTextMsg,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'
import { larkChatActions } from './lark-actions'
import { larkReplyAccount } from './lark-message-text'
import { larkRequests } from './lark-own-answers'
import { LarkRestClient } from './lark-rest-client'

const DM = 'oc_dm_ada'
const MAIN = `${APP_SCOUT}:${DM}`
const BUG = `${APP_SCOUT}:omt_bug`
const REPORT = `${APP_SCOUT}:omt_report`
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

const root = (topic: string, senderId: string, senderType: 'user' | 'app', text: string) => [
  historyTextMsg({
    id: `om_root_${topic}`,
    chatId: DM,
    threadId: `omt_${topic}`,
    createTime: '1700000000000',
    senderId,
    senderType,
    text
  })
]

describe('Lark direct message topics', () => {
  const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    const unused = () => {
      throw new Error('unused')
    }
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: unused,
      decryptString: unused
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await cleanupTopicHarness(tracker)
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
  })

  async function world(options: Parameters<typeof createTopicHarness>[1] = {}) {
    const h = await createTopicHarness(tracker, {
      messagesById: {
        om_root_bug: root('bug', APP_SCOUT, 'app', 'The build fails on step 3.'),
        om_root_report: root('report', 'ou_owner_ada', 'user', 'Numbers for the report')
      },
      ...options
    })
    const push = (id: string, text: string, topic?: string, openId = 'ou_owner_ada') =>
      h.server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: openId }, sender_type: 'user' },
        message: {
          message_id: id,
          chat_id: DM,
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text }),
          ...(topic
            ? {
                thread_id: `omt_${topic}`,
                root_id: `om_root_${topic}`,
                parent_id: `om_root_${topic}`
              }
            : {})
        }
      })
    const ask = async (id: string, text: string, topic?: string) => {
      await push(id, text, topic)
      return vi.waitFor(() => {
        const turn = h.fake.turns.find((t) => t.deliveryId === id)
        if (!turn) {
          throw new Error(`${id} not taken`)
        }
        return turn
      })
    }
    const card = (kind: 'send' | 'reply' | 'topic', targetId: string, words = '"action":"stop"') =>
      vi.waitFor(() => {
        const op = h.server.ops.find(
          (o) =>
            (kind === 'topic' ? o.kind === 'reply' && o.replyInThread === true : o.kind === kind) &&
            o.targetId === targetId &&
            o.content?.includes(words)
        )
        if (!op) {
          throw new Error(`nothing with ${words} in ${targetId}`)
        }
        return op
      })
    const emit = (externalId: string, event: object) =>
      h.fake.emit(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service reads only the fields given
        {
          conversation: { source: 'lark', externalId },
          worktreeId: 'ws',
          paneKey: externalId,
          ...event
        } as ConversationEvent
      )
    const owe = (externalId: string, deliveryId: string, prose: string) =>
      h.outbox.rows.push({
        account: larkReplyAccount(APP_SCOUT),
        deliveryId,
        conversation: { source: 'lark', externalId },
        sessionId: `sess_${externalId}`,
        epoch: 'ep_1',
        messageId: `m_${deliveryId}`,
        queued: false,
        fill: {
          outcome: 'answered',
          answerDeliveryId: deliveryId,
          filledAt: 1_700_000_002_000,
          turnStartedAt: 1,
          prose
        }
      })
    return { ...h, mention: h.push, push, ask, card, emit, owe }
  }

  const question = (raisedBy?: 'orca') => ({
    kind: 'prompt',
    prompt: {
      kind: 'question',
      promptId: `q_${raisedBy ?? 'agent'}`,
      question: `Which colour (${raisedBy ?? 'agent'})?`,
      options: [{ id: 'a', label: 'Blue' }],
      ...(raisedBy ? { raisedBy } : {})
    }
  })

  it('gives two topics opened beside the running main chat their own chats, cards and first message', async () => {
    const w = await world()
    const main = await w.ask('om_1', 'plain')
    const [bug, report] = await Promise.all([
      w.ask('om_2', 'why?', 'bug'),
      w.ask('om_3', 'add June', 'report')
    ])
    const again = await w.ask('om_4', 'and now?', 'bug')
    const plain = await w.ask('om_5', 'still the main chat')

    expect([main, bug, report, again, plain].map((t) => [t.kind, t.externalId])).toEqual([
      ['start', MAIN],
      ['start', BUG],
      ['start', REPORT],
      ['send', BUG],
      ['send', MAIN]
    ])
    expect(bug.asker?.place).toEqual({ kind: 'direct_message', id: DM })
    expect(bug.asker?.context).toEqual([
      expect.objectContaining({ kind: 'quoted', text: 'The build fails on step 3.' })
    ])
    expect(report.asker?.context).toEqual([
      expect.objectContaining({ kind: 'quoted', text: 'Numbers for the report' })
    ])
    expect(main.asker?.context).toEqual([])
    expect(again.asker?.context).toEqual([])

    await w.card('send', DM)
    expect((await w.card('topic', 'om_root_bug')).content).toContain(BUG)
    expect((await w.card('topic', 'om_root_report')).content).toContain(REPORT)
    expect(w.server.ops.filter((op) => op.kind === 'send').every((op) => op.targetId === DM)).toBe(
      true
    )
  })

  it('puts answers, files and prompts in the topic, prompts with their words and buttons, also after a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-dm-topics-'))
    tracker.dirs.push(dir)
    const stateFile = join(dir, 'state.json')
    const first = await world({ stateFile })
    await first.ask('om_1', 'why?', 'bug')
    await first.card('topic', 'om_root_bug')
    first.service.stop()
    await first.stateStore.flush()

    const w = await world({ stateFile, preLinked: [MAIN, BUG] })
    w.service.bridge.startWatching()
    w.emit(BUG, question())
    w.emit(BUG, question('orca'))
    for (const by of ['agent', 'orca']) {
      const { content } = await w.card('topic', 'om_root_bug', `Which colour (${by})?`)
      expect(content).toContain('Blue')
      expect(content).toContain('"action":"answer"')
    }
    w.owe(BUG, 'om_1', 'Step 3 needs a newer compiler.')
    w.owe(MAIN, 'om_0', 'Main chat answer.')
    w.service.repliesFilled()
    await w.card('topic', 'om_root_bug', 'Step 3 needs a newer compiler.')
    await w.card('send', DM, 'Main chat answer.')
    const path = join(dir, 'notes.txt')
    writeFileSync(path, 'notes')
    await w.service.bridge.sendFiles(BUG, 'r1', [{ path, name: 'notes.txt', isImage: false }])
    expect(w.server.ops.filter((op) => op.msgType === 'file').map((op) => op.targetId)).toEqual([
      'om_root_bug'
    ])
    expect((await w.ask('om_6', 'thanks', 'bug')).kind).toBe('send')
  })

  it('keeps two quick messages of a new topic in order and quotes its first message once', async () => {
    const w = await world()
    const getMessage = LarkRestClient.prototype.getMessage
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const spy = vi
      .spyOn(LarkRestClient.prototype, 'getMessage')
      .mockImplementationOnce(async function (this: LarkRestClient, ...args) {
        await held
        return getMessage.apply(this, args)
      })
    await w.push('om_1', 'Do not send yet', 'bug')
    await vi.waitFor(() => expect(spy).toHaveBeenCalled())
    // Acknowledged only once it was handed on, so it is under way while the first is still held.
    await w.push('om_2', 'Send the summary', 'bug')
    release()
    await vi.waitFor(() => expect(w.fake.turns).toHaveLength(2))
    expect(w.fake.turns.map((t) => [t.kind, t.deliveryId, t.asker?.context?.length])).toEqual([
      ['start', 'om_1', 1],
      ['send', 'om_2', 0]
    ])
  })

  it('answers the newest message of a topic whose first message was recalled, in a direct message or a group', async () => {
    const recalledMessageIds: string[] = []
    const w = await world({ scout: { recalledMessageIds } })
    recalledMessageIds.push('om_root_bug', 'om_root_group')
    await w.ask('om_1', 'why?', 'bug')
    await w.card('topic', 'om_1')
    w.owe(BUG, 'om_1', 'Direct answer.')
    const input = { threadId: 'omt_group', rootId: 'om_root_group', text: '@_user_1 hi' }
    for (const id of ['om_g1', 'om_g2']) {
      await w.mention(APP_SCOUT, { ...input, id })
      await vi.waitFor(() => expect(w.fake.turns.at(-1)?.deliveryId).toBe(id))
    }
    w.owe(`${APP_SCOUT}:omt_group`, 'om_g2', 'Group answer.')
    w.service.repliesFilled()
    await w.card('topic', 'om_1', 'Direct answer.')
    await w.card('topic', 'om_g2', 'Group answer.')
  })

  it('asks on the newest message when the one the running card opened on was recalled', async () => {
    const recalledMessageIds: string[] = []
    const w = await world({ scout: { recalledMessageIds } })
    const input = { threadId: 'omt_group', rootId: 'om_g1', text: '@_user_1 hi' }
    for (const id of ['om_g1', 'om_g2']) {
      await w.mention(APP_SCOUT, { ...input, id })
      await vi.waitFor(() => expect(w.fake.turns.at(-1)?.deliveryId).toBe(id))
    }
    recalledMessageIds.push('om_g1')
    w.emit(`${APP_SCOUT}:omt_group`, question())
    expect((await w.card('topic', 'om_g2', 'Which colour (agent)?')).content).toContain('Blue')
  })

  it('asks a non-blocking question in its topic past a recalled first message and takes the answer there', async () => {
    const recalledMessageIds: string[] = []
    const w = await world({ scout: { recalledMessageIds } })
    await w.ask('om_1', 'why?', 'bug')
    await w.card('topic', 'om_root_bug')
    recalledMessageIds.push('om_root_bug')
    const answer = vi.spyOn(w.fake.seam, 'answer')
    w.fake.seam.openAsyncQuestion = async () => ({ itemId: 'q_agent', text: 'Which colour?' })
    w.emit(BUG, { kind: 'turn-started', at: 1, answers: ['om_1'] })
    const ask = question()
    w.emit(BUG, { ...ask, prompt: { ...ask.prompt, byReply: true, outlivesTurn: true } })
    const { messageId, content } = await w.card('topic', 'om_1', 'Which colour (agent)?')
    expect(content).toContain(BUG)
    w.emit(BUG, { kind: 'turn-ended', turnId: null, stopReason: 'success', stateOnly: true, at: 2 })

    const tap = (openMessageId: string, promptId = 'q_agent') =>
      w.server.pushEvent(APP_SCOUT, 'card.action.trigger', {
        operator: { open_id: 'ou_owner_ada' },
        action: {
          tag: 'button',
          value: { action: 'answer', promptId, optionId: 'a', externalId: BUG }
        },
        context: { open_message_id: openMessageId, open_chat_id: DM }
      })
    expect((await tap(messageId)).ackData).toEqual({
      toast: { type: 'success', content: 'Response sent.' }
    })
    expect(
      answer.mock.calls.map(([, key, , , meta]) => [key.externalId, meta?.asker?.place])
    ).toEqual([[BUG, { kind: 'direct_message', id: DM }]])
    // Whoever tapped may be another person, so the turn's words are no longer credited to one.
    const fill = { answerDeliveryId: 'post:1', turnStartedAt: 1 }
    const row = { conversation: { source: 'lark' as const, externalId: BUG }, fill }
    expect(larkRequests(row, ['post:1'])).toEqual([
      'om_1',
      expect.stringMatching(/^prompt-answer:q_agent:/)
    ])
    // Answered once the turn ended, a question joins it no more.
    const answers = [...larkRequests(row, ['post:1'])]
    w.emit(BUG, { kind: 'turn-ended', turnId: 1, answers, stateOnly: true, at: 3 })
    const later = { ...ask.prompt, promptId: 'q_later', question: 'Which size?' }
    w.emit(BUG, { ...ask, prompt: { ...later, byReply: true, outlivesTurn: true } })
    await tap((await w.card('topic', 'om_1', 'Which size?')).messageId, 'q_later')
    expect(answer).toHaveBeenCalledTimes(2)
    expect(larkRequests(row, ['post:1'])).toEqual(answers)
    // A reply in the main chat would reach another chat of the assistant.
    expect((await tap('om_before_restart')).ackData).toMatchObject({
      toast: { content: 'Reply in this topic to answer.' }
    })
  })

  it('stops only the topic whose Stop was pressed, and passes /new to that topic alone', async () => {
    const w = await world()
    const cancel = vi.spyOn(w.fake.seam, 'cancel')
    await w.ask('om_1', 'plain')
    await w.ask('om_2', 'why?', 'bug')
    await w.ask('om_3', 'add June', 'report')
    const { messageId } = await w.card('topic', 'om_root_bug')
    const ack = await w.server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_ada' },
      action: { tag: 'button', value: { action: 'stop', externalId: BUG } },
      context: { open_message_id: messageId, open_chat_id: DM }
    })
    expect(ack.ackData).toEqual({ toast: { type: 'info', content: 'Stopping…' } })
    expect(cancel.mock.calls.map(([, key]) => key.externalId)).toEqual([BUG])

    await w.ask('om_4', '/new', 'bug')
    expect(w.fake.turns.filter((t) => t.prompt === '/new').map((t) => t.externalId)).toEqual([BUG])
  })

  it('starts a new chat for a topic used before topics had one, and again once its chat was deleted', async () => {
    const w = await world({ preLinked: [MAIN] })
    const first = await w.ask('om_1', 'go on', 'bug')
    expect([first.kind, first.externalId]).toEqual(['start', BUG])
    expect((await w.ask('om_2', 'plain')).externalId).toBe(MAIN)

    w.fake.linked.delete(BUG)
    const fresh = await w.ask('om_3', 'once more', 'bug')
    expect(fresh.kind).toBe('start')
    expect(fresh.asker?.context).toEqual([
      expect.objectContaining({ kind: 'quoted', text: 'The build fails on step 3.' })
    ])
  })

  it('keeps who may ask as in the direct message, and never mutes or leaves a topic there', async () => {
    const w = await world()
    installLocalThreadMute('lark', { isMuted: () => true, unmute: async () => undefined })
    try {
      expect((await w.ask('om_1', 'why?', 'bug')).externalId).toBe(BUG)
    } finally {
      installLocalThreadMute('lark', null)
    }
    await w.push('om_2', 'let me in', 'bug', 'ou_stranger_nora')
    await w.card('reply', 'om_2', 'Scout')
    expect(w.fake.turns.map((t) => t.deliveryId)).toEqual(['om_1'])
    const asker = { role: 'owner', place: { kind: 'direct_message', id: DM } }
    expect(askedInThread(asker, { source: 'lark', externalId: BUG })).toBe(false)
  })

  it("sends the assistant's own messages for the direct message to its main chat, not the topic", async () => {
    const w = await world()
    const { externalId } = await w.ask('om_1', 'why?', 'bug')
    const context: LocalActionContext = {
      bot: w.bots[0]!,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the action reads only larkHost.
      runtime: { larkHost: w.service } as unknown as LocalActionContext['runtime'],
      wakingTarget: {
        key: { source: 'lark', externalId },
        place: 'Ada',
        turnId: null,
        worktreeId: 'ws'
      }
    }
    for (const place of [DM, 'user:ou_owner_ada']) {
      const ref = `lark:${APP_SCOUT}:${place}`
      const args = { text: `Reminder for ${place}` }
      expect(await larkChatActions.act({ verb: 'post', ref, args }, context)).toMatchObject({
        ok: true
      })
    }
    w.owe(`${APP_SCOUT}:open_id:ou_owner_ada`, 'om_auto', 'Morning summary.')
    w.service.repliesFilled()
    await w.card('send', DM, `Reminder for ${DM}`)
    await w.card('send', 'ou_owner_ada', 'Reminder for user:ou_owner_ada')
    await w.card('send', 'ou_owner_ada', 'Morning summary.')
  })
})

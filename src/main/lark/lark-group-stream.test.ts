import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectorAskerPrompt } from '#shared/connector-asker-prompt'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { LarkHostService } from './lark-host-service'
import {
  findLarkGroupThread,
  larkConversationExternalId,
  larkReplyAccount
} from './lark-message-text'
import { larkTurnRequest, noteLarkReport, noteLarkWork } from './lark-own-answers'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'
import { installLocalThreadMute } from '../local-connectors/admission'
import {
  APP_SCOUT,
  cleanupTopicHarness,
  createTopicHarness,
  topicMentionEvent,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'

const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
const GROUP = 'oc_topic_grp'
const SAM = 'ou_member_sam'
const STOP = '"action":"stop"'
const APPROVAL = {
  promptId: 'p1',
  kind: 'approval',
  tool: 'Bash',
  options: [{ id: 'allow', label: 'Allow' }],
  raisedBy: 'conversation'
}
const LIN = 'ou_teammate_lin'
const STRANGER = 'ou_stranger'
const chatOf = (request: string) => larkConversationExternalId(APP_SCOUT, request)

const messageBy = (id: string, sender: string, type: 'user' | 'app', text: string) => [
  {
    message_id: id,
    chat_id: GROUP,
    msg_type: 'text',
    sender: { id: sender, sender_type: type },
    body: { content: JSON.stringify({ text }) }
  }
]

async function group({
  quietMs = 150,
  ...options
}: Parameters<typeof createTopicHarness>[1] & { quietMs?: number } = {}) {
  const h = await createTopicHarness(tracker, { quietMs, ...options })
  const emit = (request: string, event: object) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only the fields given
    h.fake.emit({
      conversation: { source: 'lark', externalId: chatOf(request) },
      paneKey: request,
      ...event
    } as ConversationEvent)
  const row = (id: string, chain: string, deliveryId = id): JournalConnectorReplyRow => ({
    account: larkReplyAccount(APP_SCOUT),
    deliveryId,
    conversation: { source: 'lark', externalId: chatOf(chain) },
    sessionId: `sess_${chain}`,
    epoch: 'ep_1',
    messageId: `m_${deliveryId}`,
    queued: false
  })
  /** A message that does not tag the assistant. */
  const say = (input: Parameters<typeof topicMentionEvent>[0]) => {
    const event = topicMentionEvent(input)
    event.message = Object.assign({}, event.message, { mentions: input.otherMentions ?? [] })
    return h.server.pushEvent(APP_SCOUT, 'im.message.receive_v1', event)
  }
  return {
    ...h,
    emit,
    row,
    say,
    /** A request the chat takes, its turn begun; `chain` is the request its chain of quotes began with. */
    ask: async (
      id: string,
      {
        chain = id,
        rootId = chain === id ? undefined : chain,
        parentId,
        plain
      }: { chain?: string; rootId?: string; parentId?: string; plain?: true } = {}
    ) => {
      const place = { ...(rootId ? { rootId } : {}), parentId }
      await (plain
        ? say({ id, text: id, ...place })
        : h.push(APP_SCOUT, { id, text: `@_user_1 ${id}`, ...place }))
      await vi.waitFor(() => expect(h.fake.turns.at(-1)?.deliveryId).toBe(id))
      h.outbox.rows.push(row(id, chain))
      emit(chain, { kind: 'turn-started', at: 1, answers: [id] })
    },
    answer: async (
      id: string,
      prose: string | null,
      { chain = id, deliveryId = id, at = 1 } = {}
    ) => {
      const open = h.outbox.rows.find((r) => r.deliveryId === deliveryId)
      const filled = open ?? row(id, chain, deliveryId)
      filled.fill = {
        outcome: prose === null ? 'quiet' : 'answered',
        answerDeliveryId: deliveryId,
        filledAt: 2,
        turnStartedAt: at,
        ...(prose ? { prose } : {})
      }
      void (open ?? h.outbox.rows.push(filled))
      emit(chain, {
        kind: 'turn-ended',
        turnId: at,
        at: 2,
        stateOnly: true,
        answers: open ? [id] : []
      })
      await vi.waitFor(() => expect(h.outbox.rows.some((r) => r.fill)).toBe(false))
    },
    posted: () =>
      h.server.ops
        .filter((op) => op.kind === 'reply' || op.kind === 'send')
        .map((op) => ({
          to: op.targetId,
          thread: op.replyInThread === true,
          card: op.content?.includes(STOP) === true,
          words: op.content ?? '',
          id: op.messageId!
        }))
  }
}

describe('answers in the message stream of a Feishu/Lark group', () => {
  afterEach(async () => {
    vi.restoreAllMocks()
    installLocalThreadMute('lark', null)
    setAgentSessionAttachmentStore(null)
    await cleanupTopicHarness(tracker)
  })

  it('leaves one message for a quick answer, also after its card would have come', async () => {
    const g = await group()
    await g.ask('om_quick')
    await g.answer('om_quick', 'Peppermint has none.')
    // A later request's card is there, so the first one's time is over too.
    await g.ask('om_later')
    await vi.waitFor(() => expect(g.posted().some(({ to }) => to === 'om_later')).toBe(true))
    expect(g.posted()).toMatchObject([
      { to: 'om_quick', thread: false, card: false, words: expect.stringContaining('Peppermint') },
      { to: 'om_later', card: true }
    ])
  })

  it('shows one card with Stop for a long request, then one answer', async () => {
    const g = await group()
    await g.ask('om_long')
    await vi.waitFor(() => expect(g.posted()).toHaveLength(1))
    expect(g.posted()).toMatchObject([{ to: 'om_long', thread: false, card: true }])
    await g.answer('om_long', 'All shelves counted.')
    expect(g.posted()).toHaveLength(2)
    expect(g.posted()[1]).toMatchObject({ to: 'om_long', thread: false, card: false })
    const [card] = g.posted()
    const last = g.server.ops.findLast((op) => op.messageId === card!.id)
    expect(last).toMatchObject({ kind: 'patch', content: expect.stringContaining('Done') })
  })

  /** Orca quits and comes back; `running` is the request whose turn it finds still running. */
  async function restart(g: Awaited<ReturnType<typeof group>>, running?: string) {
    g.service.stop()
    const { seam } = g.fake
    const watch = seam.watch.bind(seam)
    const conversations = running
      ? [
          {
            conversation: { source: 'lark', externalId: chatOf(running) },
            answers: [running],
            turnId: 1,
            prompt: null
          }
        ]
      : []
    seam.watch = (host, listener) => {
      const release = watch(host, listener)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only these fields
      listener({ kind: 'snapshot', conversations } as never)
      return release
    }
    const again = new LarkHostService({
      userDataPath: g.dir,
      getBots: () => g.bots,
      seam: () => seam,
      host: () => ({}),
      replyJournal: () => g.outbox.journal,
      credentialStore: g.credStore,
      stateStore: g.stateStore,
      isEnabled: () => true,
      domainOverride: g.server.baseUrl,
      quietMs: 100
    })
    tracker.services.push(again)
    await again.start()
  }

  it('still shows the card when Orca restarts before it came, and nothing twice', async () => {
    const g = await group({ quietMs: 60_000 })
    await g.ask('om_restart')
    await restart(g, 'om_restart')
    await vi.waitFor(() => expect(g.posted()).toHaveLength(1))
    expect(g.posted()).toMatchObject([{ to: 'om_restart', card: true }])
    await g.answer('om_restart', 'Back again.')
    expect(g.posted().filter(({ words }) => words.includes('Back again.'))).toHaveLength(1)
    expect(g.posted()).toHaveLength(2)
  })

  it('ends the card of a silent turn whose end was lost when Orca quit', async () => {
    const g = await group()
    await g.ask('om_quit')
    await vi.waitFor(() => expect(g.posted()).toHaveLength(1))
    const [row] = g.outbox.rows
    row!.fill = { outcome: 'quiet', answerDeliveryId: 'om_quit', filledAt: 2, turnStartedAt: 1 }
    await restart(g)
    await vi.waitFor(() => expect(g.outbox.rows).toHaveLength(0))
    const [card] = g.posted()
    expect(g.server.ops.findLast((op) => op.messageId === card!.id)?.content).toContain('Done')
    expect(g.posted()).toHaveLength(1)
  })

  it('keeps two chains apart, each answer under its own question', async () => {
    const g = await group({
      messagesById: {
        om_answer_one: messageBy('om_answer_one', APP_SCOUT, 'app', 'One.'),
        om_words: messageBy('om_words', 'ou_owner_ada', 'user', 'Nice.')
      }
    })
    g.bots[0]!.larkApps![0]!.groupDefaults = { allText: true }
    await Promise.all([
      g.say({ id: 'om_one', text: 'one' }),
      g.push(APP_SCOUT, { id: 'om_two', text: '@_user_1 two', senderOpenId: SAM })
    ])
    await vi.waitFor(() => expect(g.fake.turns).toHaveLength(2))
    expect(new Set(g.fake.turns.map((turn) => turn.externalId))).toEqual(
      new Set([chatOf('om_one'), chatOf('om_two')])
    )
    await g.say({ id: 'om_one', text: 'one' })
    g.bots[0]!.larkApps![0]!.groupDefaults = { allText: false }
    await g.answer('om_two', 'Two.')
    await g.answer('om_one', 'One.')
    expect(g.posted().map(({ to }) => to)).toEqual(['om_two', 'om_one'])

    // People quoting each other are left alone; quoting the assistant goes on in its chain.
    await g.say({
      id: 'om_chatter',
      text: 'agreed',
      rootId: 'om_one',
      parentId: 'om_words',
      senderOpenId: SAM
    })
    await g.ask('om_more', { chain: 'om_one', parentId: 'om_answer_one', plain: true })
    expect(g.fake.turns.map((turn) => turn.deliveryId)).not.toContain('om_chatter')
    expect(g.fake.turns.at(-1)).toMatchObject({ kind: 'send', externalId: chatOf('om_one') })
    await g.answer('om_more', 'More.', { chain: 'om_one' })
    expect(g.posted().at(-1)).toMatchObject({ to: 'om_more', thread: false })
  })

  it('turns away somebody who may not ask and quotes the assistant', async () => {
    const g = await group({
      messagesById: { om_answer: messageBy('om_answer', APP_SCOUT, 'app', 'Yes.') }
    })
    await g.ask('om_first')
    await g.say({
      id: 'om_stranger',
      text: 'and me?',
      rootId: 'om_first',
      parentId: 'om_answer',
      senderOpenId: 'ou_stranger'
    })
    await vi.waitFor(() =>
      expect(g.server.ops).toContainEqual(
        expect.objectContaining({
          kind: 'private',
          targetId: expect.stringMatching(/:ou_stranger$/)
        })
      )
    )
    expect(g.fake.turns).toHaveLength(1)
  })

  it('tries a private refusal again after an outage, once an hour where Lark takes none, and never says it to all', async () => {
    const refusal = { httpStatus: 400, code: 230001, msg: 'invalid request' }
    const errors = [{ httpStatus: 502, code: 1, msg: 'bad gateway' }, refusal, refusal]
    const g = await group({ scout: { privateCardErrors: errors } })
    const ask = (id: string) =>
      g.push(APP_SCOUT, { id, text: '@_user_1 hello', senderOpenId: 'ou_stranger' })
    await ask('om_outage')
    await vi.waitFor(() => expect(errors).toHaveLength(2))
    await ask('om_again')
    await vi.waitFor(() => expect(errors).toHaveLength(1))
    await ask('om_third')
    await g.ask('om_owner')
    expect(errors).toHaveLength(1)
    expect(g.server.ops.filter(({ content }) => content?.includes('people they added'))).toEqual([])
  })

  it('stops by the word while there is no card, also while the chat still starts', async () => {
    const g = await group({
      quietMs: 60_000,
      messagesById: { om_slow: messageBy('om_slow', 'ou_owner_ada', 'user', 'count') }
    })
    const cancel = vi.spyOn(g.fake.seam, 'cancel')
    const start = g.fake.seam.start
    vi.spyOn(g.fake.seam, 'start').mockImplementation(async (...args) => {
      await start(...args)
      return new Promise<never>(() => {})
    })
    await g.push(APP_SCOUT, { id: 'om_slow', text: '@_user_1 count' })
    await vi.waitFor(() => expect(g.fake.turns).toHaveLength(1))
    // One refused beside it leaves the first still starting.
    const send = vi
      .spyOn(g.fake.seam, 'send')
      .mockResolvedValue({ outcome: 'refused', reason: 'conversation_cancelled' })
    await g.push(APP_SCOUT, { id: 'om_more', text: '@_user_1 twice', rootId: 'om_slow' })
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    await g.say({
      id: 'om_stop',
      text: 'Stop.',
      rootId: 'om_slow',
      parentId: 'om_slow'
    })
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1))
    expect(cancel.mock.calls[0]![1]).toEqual({ source: 'lark', externalId: chatOf('om_slow') })
    expect(g.fake.turns).toHaveLength(1)
  })

  it('lets a person who may ask only as part of the group stop, and starts nothing by it', async () => {
    const g = await group({
      quietMs: 60_000,
      messagesById: { om_lin: messageBy('om_lin', LIN, 'user', 'count') }
    })
    const cancel = vi.spyOn(g.fake.seam, 'cancel')
    const stopBy = (id: string, senderOpenId: string) =>
      g.say({ id, text: 'Stop!', rootId: 'om_lin', parentId: 'om_lin', senderOpenId })
    g.bots[0]!.members.push({
      id: GROUP,
      name: 'Release Room',
      kind: 'group',
      source: 'lark',
      workspaceId: APP_SCOUT
    })
    await g.push(APP_SCOUT, { id: 'om_lin', text: '@_user_1 count', senderOpenId: LIN })
    await vi.waitFor(() => expect(g.fake.turns).toHaveLength(1))
    g.outbox.rows.push(g.row('om_lin', 'om_lin'))
    await stopBy('om_stop', LIN)
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1))

    // With nothing left to stop, the word to a colleague is no question.
    await g.answer('om_lin', 'Counted.')
    await stopBy('om_late_stop', SAM)
    await g.ask('om_after')
    expect(g.fake.turns.map((turn) => turn.deliveryId)).toEqual(['om_lin', 'om_after'])
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('leaves work alone when "stop" quotes a colleague, and stops it on a quote of its request', async () => {
    const g = await group({
      quietMs: 60_000,
      messagesById: {
        om_post: messageBy('om_post', LIN, 'user', 'Party on Friday.'),
        om_ada: messageBy('om_ada', 'ou_owner_ada', 'user', 'when?')
      }
    })
    const cancel = vi.spyOn(g.fake.seam, 'cancel')
    await g.ask('om_ada', { rootId: 'om_post', parentId: 'om_post' })
    const stop = (id: string, parentId: string) =>
      g.say({ id, text: 'stop', rootId: 'om_post', parentId, senderOpenId: SAM })
    await stop('om_to_lin', 'om_post')
    // The next message of the chain is handled after it.
    await g.ask('om_next', { chain: 'om_ada', rootId: 'om_post', parentId: 'om_ada' })
    expect(cancel).not.toHaveBeenCalled()
    await stop('om_to_ada', 'om_ada')
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1))
    expect(g.fake.turns.map((turn) => turn.deliveryId)).toEqual(['om_ada', 'om_next'])
  })

  it('shows the card for work that goes on after a button was tapped', async () => {
    const g = await group()
    await g.ask('om_allow')
    g.emit('om_allow', { kind: 'prompt', prompt: APPROVAL, answers: ['om_allow'] })
    await vi.waitFor(() => expect(g.posted()).toHaveLength(1))
    // Another request's card is there: this one's time is over, and the question held it.
    await g.ask('om_later')
    await vi.waitFor(() => expect(g.posted()).toHaveLength(2))
    expect(g.posted().map(({ to, card }) => [to, card])).toEqual([
      ['om_allow', false],
      ['om_later', true]
    ])
    await g.server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_ada' },
      context: { open_message_id: g.posted()[0]!.id, open_chat_id: GROUP },
      action: { value: { action: 'answer', optionId: 'allow', promptId: 'p1' } }
    })
    await vi.waitFor(() => expect(g.posted()[2]).toMatchObject({ to: 'om_allow', card: true }))
  })

  it('takes a quote of its question as the answer, then shows the card for the work after it', async () => {
    const messagesById: Record<string, Record<string, unknown>[]> = {}
    const g = await group({ messagesById })
    const answer = vi.spyOn(g.fake.seam, 'answer')
    await g.ask('om_book')
    const prompt = { promptId: 'p1', kind: 'unsupported', byReply: true, title: 'Which day?' }
    g.emit('om_book', { kind: 'prompt', prompt, answers: ['om_book'] })
    await vi.waitFor(() => expect(g.posted()).toMatchObject([{ to: 'om_book', card: false }]))
    const asked = g.posted()[0]!.id
    messagesById[asked] = messageBy(asked, APP_SCOUT, 'app', 'Which day?')
    messagesById.om_book = messageBy('om_book', 'ou_owner_ada', 'user', 'book a table')
    const say = (id: string, parentId: string) =>
      g.say({ id, text: 'Friday', rootId: 'om_book', parentId, createTime: '4000000000000' })
    // Said to the colleague who asked.
    await say('om_aside', 'om_book')
    await say('om_friday', asked)
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(1))
    expect(answer.mock.calls[0]).toMatchObject([
      {},
      { externalId: chatOf('om_book') },
      'p1',
      { text: 'Friday' },
      { deliveryId: 'om_friday' }
    ])
    await vi.waitFor(() => expect(g.posted()[1]).toMatchObject({ to: 'om_book', card: true }))
    expect(g.fake.turns).toHaveLength(1)
  })

  it('posts no card behind an answer that was saved while the card was looked up', async () => {
    const g = await group()
    const read = g.outbox.journal.read
    let looked = () => {}
    const lookup = new Promise<void>((resolve) => (looked = resolve))
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    g.outbox.journal.read = async (...args) => {
      const rows = structuredClone(await read(...args))
      if (args[1]?.unfilledOnly) {
        looked()
        await held
      }
      return rows
    }
    await g.ask('om_race')
    await lookup
    const answered = g.answer('om_race', 'Quick after all.')
    await g.ask('om_next')
    void g.answer('om_next', 'Sent meanwhile.')
    await vi.waitFor(() => expect(g.posted().some(({ to }) => to === 'om_next')).toBe(true))
    release()
    await answered
    // Shown in the chain's order, so whatever card was looked up is there before it.
    g.emit('om_race', { kind: 'prompt', prompt: APPROVAL, answers: ['om_race'] })
    const inRace = () => g.posted().filter(({ to }) => to === 'om_race')
    await vi.waitFor(() => expect(inRace().at(-1)!.words).toContain('Approve Bash'))
    const words = inRace().slice(0, -1)
    expect(words.at(-1)!.words).toContain('Quick after all.')
    for (const { id } of words.filter(({ card }) => card)) {
      expect(g.server.ops.findLast((op) => op.messageId === id)?.content).toContain('Done')
    }
  })

  it('keeps one chat for two people who quote one post at the same moment', async () => {
    const g = await group({
      messagesById: { om_post: messageBy('om_post', LIN, 'user', 'Party on Friday.') }
    })
    const quote = (id: string, senderOpenId?: string) =>
      g.push(APP_SCOUT, {
        id,
        text: '@_user_1 when?',
        rootId: 'om_post',
        parentId: 'om_post',
        senderOpenId
      })
    await Promise.all([quote('om_ada'), quote('om_sam', SAM)])
    await vi.waitFor(() => expect(g.fake.turns).toHaveLength(2))
    expect(new Set(g.fake.turns.map((turn) => turn.externalId)).size).toBe(1)
  })

  it('keeps one chat when a question is quoted while its picture still loads', async () => {
    const g = await group({
      messagesById: { om_picture: messageBy('om_picture', 'ou_owner_ada', 'user', 'what is it?') }
    })
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(join(g.dir, 'files'), { hasSession: () => true })
    )
    let loaded = () => {}
    const loading = new Promise<void>((resolve) => (loaded = resolve))
    const download = vi
      .spyOn(LarkRestClient.prototype, 'downloadMessageResource')
      .mockImplementation(async () => {
        await loading
        throw new Error('gone')
      })
    const question = topicMentionEvent({ id: 'om_picture', text: '' })
    question.message = Object.assign({}, question.message, {
      message_type: 'post',
      content: JSON.stringify({
        content: [
          [
            { tag: 'at', user_id: '@_user_1' },
            { tag: 'text', text: ' what is it?' },
            { tag: 'img', image_key: 'img_1' }
          ]
        ]
      })
    })
    void g.server.pushEvent(APP_SCOUT, 'im.message.receive_v1', question)
    await vi.waitFor(() => expect(download).toHaveBeenCalled())
    await g.push(APP_SCOUT, {
      id: 'om_quoting',
      text: '@_user_1 and how old?',
      rootId: 'om_picture',
      parentId: 'om_picture',
      senderOpenId: SAM
    })
    const inThread = { threadId: 'omt_picture', rootId: 'om_picture', parentId: 'om_picture' }
    await g.say({ id: 'om_early', text: 'how big?', ...inThread })
    loaded()
    await vi.waitFor(() => expect(g.fake.turns).toHaveLength(3))
    expect(new Set(g.fake.turns.map((turn) => turn.externalId))).toEqual(
      new Set([chatOf('om_picture')])
    )
    expect(g.fake.turns[0]!.deliveryId).toBe('om_picture')

    // One of the next two quotes an answer that Lark sent without its quote.
    const chain = g.stateStore.findThread(APP_SCOUT, { threadId: 'om_picture' })!
    g.stateStore.upsertThread({ ...chain, unquotedIds: ['om_loose'] })
    const reloading = new Promise<void>((resolve) => (loaded = resolve))
    download.mockImplementation(async () => {
      await reloading
      throw new Error('gone')
    })
    const place = { message_id: 'om_third', root_id: 'om_picture', parent_id: 'om_picture' }
    question.message = Object.assign({}, question.message, place)
    void g.server.pushEvent(APP_SCOUT, 'im.message.receive_v1', question)
    await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(2))
    await g.push(APP_SCOUT, { id: 'om_fourth', text: '@_user_1 and?', rootId: 'om_loose' })
    // And one is written in the thread on the question.
    await g.say({ id: 'om_fifth', text: 'so?', ...inThread })
    loaded()
    await vi.waitFor(() => expect(g.fake.turns).toHaveLength(6))
    expect(g.fake.turns.slice(3).map((turn) => turn.deliveryId)).toEqual([
      'om_third',
      'om_fourth',
      'om_fifth'
    ])
  })

  it('leaves a thread on a post alone that a chain only quoted, not one on its question', async () => {
    const g = await group({
      quietMs: 60_000,
      messagesById: { om_post: messageBy('om_post', LIN, 'user', 'Party on Friday.') }
    })
    await g.ask('om_ada', { rootId: 'om_post', parentId: 'om_post' })
    const inThread = (id: string, threadId: string, rootId: string) =>
      g.say({ id, text: 'should I bring snacks?', threadId, rootId, senderOpenId: SAM })
    await inThread('om_to_lin', 'omt_lin', 'om_post')
    await inThread('om_to_ada', 'omt_ada', 'om_ada')
    await vi.waitFor(() => expect(g.fake.turns.at(-1)!.deliveryId).toBe('om_to_ada'))
    // The card of a mention there must not open a thread on Lin's post.
    const thread = { threadId: 'omt_ada', rootId: 'om_ada' }
    await g.push(APP_SCOUT, { id: 'om_tagged', text: '@_user_1 really?', ...thread })
    await vi.waitFor(() => expect(g.posted().map(({ to }) => to)).toEqual(['om_tagged']))
    await g.ask('om_own')
    await inThread('om_to_scout', 'omt_scout', 'om_own')
    await vi.waitFor(() => expect(g.fake.turns.at(-1)!.deliveryId).toBe('om_to_scout'))
    expect(g.fake.turns.map((turn) => turn.deliveryId)).toEqual([
      'om_ada',
      'om_to_ada',
      'om_tagged',
      'om_own',
      'om_to_scout'
    ])
  })

  it('takes a quote Lark cannot read as nobody spoken to', async () => {
    const g = await group({ scout: { getMessageError: { httpStatus: 429, code: 1, msg: 'busy' } } })
    await g.ask('om_left')
    await g.answer('om_left', 'Yes.')
    const unmute = vi.fn(async () => undefined)
    installLocalThreadMute('lark', { isMuted: (id) => id === chatOf('om_left'), unmute })
    const say = (id: string, chain: string, senderOpenId: string) =>
      g.say({ id, text: 'really?', rootId: chain, parentId: 'om_unread', senderOpenId })
    await say('om_colleague', 'om_left', SAM)
    await g.ask('om_open')
    await say('om_unknown', 'om_open', STRANGER)
    // Somebody invited is still heard there, so no follow-up is lost.
    await say('om_invited', 'om_open', SAM)
    await vi.waitFor(() =>
      expect(g.fake.turns.map((turn) => turn.deliveryId)).toEqual([
        'om_left',
        'om_open',
        'om_invited'
      ])
    )
    expect(unmute).not.toHaveBeenCalled()
    expect(g.posted().map(({ to }) => to)).not.toContain('om_unknown')
  })

  it('tells a new thread on an answer what that answer said', async () => {
    const answer = {
      ...messageBy('om_said', APP_SCOUT, 'app', 'Hojicha, a roasted green tea.')[0],
      thread_id: 'omt_new',
      create_time: '1700000000000'
    }
    const g = await group({ threadMessages: { omt_new: [answer] } })
    await g.push(APP_SCOUT, {
      id: 'om_shorter',
      text: '@_user_1 shorter',
      threadId: 'omt_new',
      rootId: 'om_said',
      parentId: 'om_said',
      createTime: '1700000001000'
    })
    await vi.waitFor(() => expect(g.fake.turns).toHaveLength(1))
    expect(g.fake.turns[0]!.asker?.context).toMatchObject([
      { kind: 'bot', text: 'Hojicha, a roasted green tea.' }
    ])
  })

  it('posts the answer once without its quote when the question was taken back, and goes on from it', async () => {
    const recalledMessageIds: string[] = []
    const messagesById: Record<string, Record<string, unknown>[]> = {}
    const dir = mkdtempSync(join(tmpdir(), 'lark-stream-test-'))
    tracker.dirs.push(dir)
    const stateFile = join(dir, 'state.json')
    const g = await group({ scout: { recalledMessageIds }, messagesById, stateFile })
    await g.ask('om_gone')
    recalledMessageIds.push('om_gone')
    await g.answer('om_gone', 'Ginger.')
    expect(g.posted().filter(({ words }) => words.includes('Ginger.'))).toMatchObject([
      { to: GROUP }
    ])
    const { id } = g.posted().at(-1)!
    messagesById[id] = messageBy(id, APP_SCOUT, 'app', 'Ginger.')
    await g.ask('om_on', { chain: 'om_gone', rootId: id, parentId: id, plain: true })
    expect(g.fake.turns.at(-1)).toMatchObject({ kind: 'send', externalId: chatOf('om_gone') })
    // A thread on it is new, as on any answer.
    await g.push(APP_SCOUT, { id: 'om_t', text: '@_user_1 why?', threadId: 'omt_why', rootId: id })
    await vi.waitFor(() => expect(g.fake.turns.at(-1)?.externalId).toBe(chatOf('omt_why')))
    // Also after a restart.
    await g.stateStore.flush()
    const reloaded = new LarkStateStore(stateFile)
    await reloaded.load()
    expect(findLarkGroupThread(reloaded, { appId: APP_SCOUT, rootId: id })?.threadId).toBe(
      'om_gone'
    )
    reloaded.close()
  })

  it('gives no warning on a quote of its own file, and never calls the group a thread', async () => {
    const file = {
      ...messageBy('om_file', APP_SCOUT, 'app', '')[0],
      msg_type: 'file',
      body: { content: JSON.stringify({ file_key: 'file_1', file_name: 'reply.md' }) }
    }
    const chatter = Array.from({ length: 25 }, (_, n) => ({
      ...messageBy(`om_c${n}`, SAM, 'user', `Line ${n}`)[0],
      create_time: String(1_700_000_000_000 + n)
    }))
    const g = await group({
      messagesById: { om_file: [file] },
      threadMessages: { [GROUP]: chatter }
    })
    await g.ask('om_about', { rootId: 'om_c2', parentId: 'om_file' })
    const kinds = g.fake.turns[0]!.asker!.context!.map(({ kind }) => kind)
    expect(kinds).toContain('quoted')
    expect(kinds).not.toContain('more')
    expect(g.posted().filter(({ words }) => words.includes('Skipped'))).toEqual([])
  })

  it('shows the card at the first step in a thread an automation answers in', async () => {
    const g = await group({ quietMs: 60_000 })
    const run = { threadId: 'om_run', rootMessageId: 'om_run', openedByRun: true as const }
    g.stateStore.upsertThread({ appId: APP_SCOUT, chatId: GROUP, botId: g.bots[0]!.id, ...run })
    g.fake.linked.add(chatOf('om_run'))
    await g.say({ id: 'om_logs', text: 'and the logs?', threadId: 'omt_run', rootId: 'om_run' })
    await vi.waitFor(() => expect(g.fake.turns).toHaveLength(1))
    g.outbox.rows.push(g.row('om_logs', 'om_run'))
    g.emit('om_run', { kind: 'turn-started', at: 1, answers: ['om_logs'] })
    g.emit('om_run', { kind: 'activity', turnId: 1, text: 'Reading logs', answers: ['om_logs'] })
    await vi.waitFor(() =>
      expect(g.posted()).toMatchObject([{ to: 'om_run', thread: true, card: true }])
    )
  })

  it('says in the group why a request never reached the assistant', async () => {
    const g = await group({
      messagesById: { om_answer: messageBy('om_answer', APP_SCOUT, 'app', 'Yes.') }
    })
    await g.ask('om_first')
    const send = vi.spyOn(g.fake.seam, 'send').mockResolvedValue({
      outcome: 'refused',
      reason: 'agent_not_reachable'
    })
    const quote = { rootId: 'om_first', parentId: 'om_answer' }
    // A quote of its answer that names only a colleague is for them.
    await g.say({
      id: 'om_to_sam',
      text: '@_user_2 sure?',
      ...quote,
      otherMentions: [{ key: '@_user_2', id: { open_id: SAM }, name: 'Sam' }]
    })
    await g.say({ id: 'om_lost', text: 'sure?', ...quote })
    await vi.waitFor(() =>
      expect(g.posted()).toContainEqual(
        expect.objectContaining({
          to: 'om_lost',
          thread: false,
          words: expect.stringContaining('reach the agent in Orca')
        })
      )
    )
    expect(send).toHaveBeenCalledOnce()
    expect(g.posted().map(({ to }) => to)).not.toContain('om_to_sam')
  })

  it('sends a file under the request it is for, not one that waits', async () => {
    const g = await group()
    await g.ask('om_menu')
    await g.push(APP_SCOUT, { id: 'om_waits', text: '@_user_1 and?', rootId: 'om_menu' })
    await vi.waitFor(() => expect(g.fake.turns).toHaveLength(2))
    const path = join(g.dir, 'menu.txt')
    writeFileSync(path, 'Fern tea')
    const file = { path, name: 'menu.txt', isImage: false }
    await g.service.bridge.sendFiles(chatOf('om_menu'), 'reply_1', [file])
    expect(g.posted().map(({ to }) => to)).toEqual(['om_menu'])
  })

  it('starts a new chain from the last group messages, and without them when it may not read', async () => {
    const said = {
      message_id: 'om_said',
      chat_id: GROUP,
      msg_type: 'text',
      create_time: '1700000000000',
      sender: { id: SAM, id_type: 'open_id', sender_type: 'user' },
      body: { content: JSON.stringify({ text: 'The party is on Friday.' }) }
    }
    const reads = await group({ threadMessages: { [GROUP]: [said] } })
    await reads.ask('om_when')
    const { asker } = reads.fake.turns[0]!
    expect(connectorAskerPrompt('lark', asker!).text).toContain('[Orca: earlier in the group, from')
    expect(asker?.context).toMatchObject([{ kind: 'earlier', text: 'The party is on Friday.' }])

    const blind = await group({ threadMessages: { [GROUP]: [said] }, groupMsgMissing: true })
    await blind.ask('om_when')
    expect(blind.fake.turns[0]!.asker?.context).toEqual([])
  })

  it('waits for the end of a silent turn, and does without one that never comes', async () => {
    const g = await group()
    const fill = (id: string, prose?: string) => {
      const row = g.outbox.rows.find((r) => r.deliveryId === id)!
      const outcome = prose ? 'answered' : 'quiet'
      row.fill = { outcome, answerDeliveryId: id, filledAt: 2, turnStartedAt: 1, prose }
      g.service.repliesFilled()
    }
    const cardOf = (id: string) => g.posted().find(({ to, card }) => to === id && card)
    /** Saves the silent end, then sees two later answers of another chain go out past it. */
    const silent = async (id: string) => {
      fill(id)
      for (const next of [`${id}_a`, `${id}_b`]) {
        await g.ask(next)
        fill(next, next)
        await vi.waitFor(() => expect(g.outbox.rows.map((r) => r.deliveryId)).toEqual([id]))
      }
    }
    const shown = (id: string) =>
      g.server.ops.findLast((op) => op.messageId === cardOf(id)?.id)?.content

    // The work is told of only after the silent end was saved.
    await g.ask('om_late')
    await vi.waitFor(() => expect(cardOf('om_late')).toBeDefined())
    await silent('om_late')
    g.emit('om_late', { kind: 'workers', running: false, open: 0, active: 0, tasks: 1 })
    g.emit('om_late', {
      kind: 'turn-ended',
      turnId: 1,
      at: 2,
      stateOnly: true,
      answers: ['om_late']
    })
    await vi.waitFor(() => expect(g.outbox.rows).toHaveLength(0))
    expect(shown('om_late')).toContain('Working in the background')

    await g.ask('om_lost')
    await vi.waitFor(() => expect(cardOf('om_lost')).toBeDefined())
    await silent('om_lost')
    await vi.waitFor(() => expect(g.outbox.rows).toHaveLength(0), 4_000)
    expect(shown('om_lost')).toContain('Done')
    expect(g.posted().filter(({ to }) => to === 'om_lost')).toHaveLength(1)
  })

  it.each([
    ['a chat closed before its turn end was told', 'quiet', true],
    ['a turn whose agent crashed', 'interrupted', false]
  ] as const)('ends the card of %s', async (_what, outcome, closed) => {
    const g = await group()
    await g.ask('om_gone')
    await vi.waitFor(() => expect(g.posted()).toHaveLength(1))
    const [row] = g.outbox.rows
    row!.fill = { outcome, answerDeliveryId: 'om_gone', filledAt: 2, turnStartedAt: 1 }
    g.service.repliesFilled()
    void (closed && g.emit('om_gone', { kind: 'unlinked' }))
    await vi.waitFor(() => expect(g.outbox.rows).toHaveLength(0), closed ? 4_000 : 1_000)
    const [card] = g.posted()
    expect(g.server.ops.findLast((op) => op.messageId === card!.id)?.content).not.toContain(STOP)
  })

  it('says that work goes on also when the first try fails', async () => {
    const g = await group({
      quietMs: 60_000,
      scout: { replyFaults: ['failed'], replyFaultsFor: /om_retry/ }
    })
    await g.ask('om_retry')
    g.emit('om_retry', { kind: 'workers', running: false, open: 0, active: 0, tasks: 1 })
    await g.answer('om_retry', null)
    expect(g.posted()).toMatchObject([
      { to: 'om_retry', words: expect.stringContaining('Working in the background') }
    ])
  })

  it('says that work goes on after a turn without words, and quotes its question with the result', async () => {
    const g = await group({ quietMs: 60_000 })
    await g.ask('om_work')
    g.emit('om_work', { kind: 'workers', running: false, open: 0, active: 0, tasks: 1 })
    await g.answer('om_work', null)
    expect(g.posted()).toMatchObject([
      { to: 'om_work', card: false, words: expect.stringContaining('Working in the background') }
    ])
    await g.ask('om_other', { chain: 'om_work' })
    await g.answer('om_other', 'Green tea.', { chain: 'om_work' })
    noteLarkReport({
      conversation: { source: 'lark', externalId: chatOf('om_work') },
      turnId: 7,
      answerDeliveryId: 'om_work'
    })
    // A file sent now is for that question too, also once the words count as nobody's.
    expect(larkTurnRequest(chatOf('om_work'))).toEqual(['om_work'])
    noteLarkWork(chatOf('om_work'), 7)
    await g.answer('om_work', 'Shelves counted.', { deliveryId: 'report:000000007', at: 7 })
    expect(g.posted().at(-1)).toMatchObject({
      to: 'om_work',
      words: expect.stringContaining('Shelves counted.')
    })
    expect(g.posted()).toHaveLength(3)
  })
})

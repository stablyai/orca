import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectorAskerPrompt } from '../../shared/connector-asker-prompt'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import { noteLarkReport } from './lark-own-answers'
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
  const h = await createTopicHarness(tracker, { timing: { quietMs }, ...options })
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
  /** A message that tags nobody. */
  const say = (input: Parameters<typeof topicMentionEvent>[0]) => {
    const event = topicMentionEvent(input)
    event.message = Object.assign({}, event.message, { mentions: [] })
    return h.server.pushEvent(APP_SCOUT, 'im.message.receive_v1', event)
  }
  return {
    ...h,
    emit,
    say,
    /** A request the chat takes, its turn begun; `chain` is the request its chain of quotes began with. */
    ask: async (
      id: string,
      { chain = id, parentId, plain }: { chain?: string; parentId?: string; plain?: true } = {}
    ) => {
      const place = { ...(chain === id ? {} : { rootId: chain }), parentId }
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
    await Promise.all([
      g.push(APP_SCOUT, { id: 'om_one', text: '@_user_1 one' }),
      g.push(APP_SCOUT, { id: 'om_two', text: '@_user_1 two', senderOpenId: SAM })
    ])
    await vi.waitFor(() => expect(g.fake.turns).toHaveLength(2))
    expect(new Set(g.fake.turns.map((turn) => turn.externalId))).toEqual(
      new Set([chatOf('om_one'), chatOf('om_two')])
    )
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
    await vi.waitFor(() => expect(g.posted().map(({ to }) => to)).toContain('om_stranger'))
    expect(g.fake.turns).toHaveLength(1)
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

  it('posts the answer once without its quote when the question was taken back', async () => {
    const recalledMessageIds: string[] = []
    const g = await group({ scout: { recalledMessageIds } })
    await g.ask('om_gone')
    recalledMessageIds.push('om_gone')
    await g.answer('om_gone', 'Ginger.')
    expect(g.posted().filter(({ words }) => words.includes('Ginger.'))).toMatchObject([
      { to: GROUP }
    ])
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
    await g.answer('om_work', 'Shelves counted.', { deliveryId: 'report:000000007', at: 7 })
    expect(g.posted().at(-1)).toMatchObject({
      to: 'om_work',
      words: expect.stringContaining('Shelves counted.')
    })
    expect(g.posted()).toHaveLength(3)
  })
})

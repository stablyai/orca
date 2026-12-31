import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotMember } from '#shared/bot-types'
import { connectorAskerPrompt } from '#shared/connector-asker-prompt'
import { installLocalThreadMute } from '../local-connectors/admission'
import { MAX_BOT_ASKS_IN_A_ROW } from '../local-connectors/bot-asks'
import { larkReplyAccount } from './lark-message-text'
import {
  asLarkAsker,
  larkRequests,
  noteLarkReport,
  noteLarkRequest,
  noteLarkTurn,
  sendOwnLarkAnswer
} from './lark-own-answers'
import {
  APP_PIP,
  APP_SCOUT,
  cleanupTopicHarness,
  createTopicHarness,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'

// Each app sees the other under an id of its own, as on Lark.
const SCOUT = { app: APP_SCOUT, self: 'ou_bot_scout', seenByOther: 'ou_pip_sees_scout' }
const PIP = { app: APP_PIP, self: 'ou_bot_pip', seenByOther: 'ou_scout_sees_pip' }
type Peer = typeof SCOUT

const allow = (peer: Peer, on: Peer): BotMember => ({
  id: peer.seenByOther,
  name: peer === PIP ? 'Pip' : 'Scout',
  source: 'lark',
  workspaceId: on.app
})

/** Another bot's card as Lark delivers it: a picture, and the card itself in user_dsl. */
function cardFrom(sender: Peer, to: Peer, input: Record<string, unknown> & { id: string }) {
  const markdown = `<at id=ou_senders_view mention_key=@_user_1></at> ${String(input.words ?? 'ship it?')}`
  return {
    sender: {
      sender_id: { open_id: input.senderOpenId ?? sender.seenByOther },
      sender_type: 'bot'
    },
    message: {
      message_id: input.id,
      chat_id: 'oc_topic_grp',
      chat_type: input.chatType ?? 'group',
      ...(input.threadId ? { thread_id: input.threadId } : {}),
      ...(input.rootId ? { root_id: input.rootId } : {}),
      message_type: 'interactive',
      content: JSON.stringify({
        title: null,
        elements: [[{ tag: 'img', image_key: 'img_1' }]],
        user_dsl: JSON.stringify({
          schema: '2.0',
          body: {
            elements: [
              { tag: 'markdown', content: markdown },
              { tag: 'markdown', content: "<font color='grey'>Pip</font>" }
            ]
          }
        })
      }),
      mentions: input.mentions ?? [
        { key: '@_user_1', id: { open_id: to.self }, name: 'Scout', mentioned_type: 'bot' }
      ]
    }
  }
}

describe('another bot asking on Feishu/Lark', () => {
  const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
  afterEach(() => {
    installLocalThreadMute('lark', null)
    return cleanupTopicHarness(tracker)
  })
  type Harness = Awaited<ReturnType<typeof createTopicHarness>>

  const start = async (members: BotMember[] = [allow(PIP, SCOUT)]) => {
    const h = await createTopicHarness(tracker)
    h.bots[0]!.members = members
    return h
  }
  // The event is acknowledged only once its message was routed.
  const ask = (h: Harness, input: Parameters<typeof cardFrom>[2]) =>
    h.server.pushEvent(APP_SCOUT, 'im.message.receive_v1', cardFrom(PIP, SCOUT, input))
  // Routed in order, so its turn arriving last shows that nothing before it was still on the way.
  const personAsks = async (h: Harness, turns: number) => {
    await h.push(APP_SCOUT, { id: 'om_marker', text: '@_user_1 still there?' })
    await vi.waitFor(() => expect(h.fake.turns.at(-1)?.asker?.text).toBe('still there?'))
    expect(h.fake.turns).toHaveLength(turns)
  }

  it('answers one on Who can ask that tags it, as that bot and never as a person', async () => {
    const h = await start()
    await ask(h, { id: 'om_ask', words: 'can you **check** the build?' })
    await vi.waitFor(() => expect(h.fake.turns).toHaveLength(1))
    const { asker } = h.fake.turns[0]!
    expect(asker).toMatchObject({ app: true, role: 'member', userId: PIP.seenByOther, name: 'Pip' })
    expect(asker?.text).toBe('can you **check** the build?\nPip')
    expect(asker?.note).toBeUndefined()
    expect(connectorAskerPrompt('lark', asker!).text).toContain(
      `from <@${PIP.seenByOther}|Pip>, another app your owner lets ask you (not a person, not your owner)`
    )
  })

  it('stays silent for every other bot message, so two bots can never answer refusals', async () => {
    const h = await start([])
    await ask(h, { id: 'om_unlisted' })
    // Anyone in an allowed group may ask, but a bot has to be on the list itself.
    h.bots[0]!.members = [
      { id: 'oc_topic_grp', name: 'Ops', kind: 'group', source: 'lark', workspaceId: APP_SCOUT }
    ]
    await ask(h, { id: 'om_group_only' })
    h.bots[0]!.members = [
      allow(PIP, SCOUT),
      { ...allow(PIP, SCOUT), id: SCOUT.self },
      { ...allow(PIP, SCOUT), id: 'ou_owner_ada' }
    ]
    await ask(h, { id: 'om_untagged', mentions: [] })
    await ask(h, { id: 'om_all', mentions: [{ key: '@_all', id: { open_id: '' }, name: 'all' }] })
    await ask(h, { id: 'om_dm', chatType: 'p2p' })
    await ask(h, { id: 'om_own', senderOpenId: SCOUT.self })
    await ask(h, { id: 'om_as_owner', senderOpenId: 'ou_owner_ada' })
    h.bots[0]!.paused = true
    await ask(h, { id: 'om_paused' })
    expect(h.server.ops).toEqual([])
    expect(h.stateStore.listSeenPeople(APP_SCOUT)).toEqual([])
    h.bots[0]!.paused = false
    await personAsks(h, 1)
  })

  it('ends a loop between two of our own bots that always tag each other', async () => {
    const h = await start()
    h.bots[1]!.members = [allow(SCOUT, PIP)]
    await h.push(APP_SCOUT, { id: 'om_kickoff', text: '@_user_1 sort it out with Pip' })
    const last = 2 * MAX_BOT_ASKS_IN_A_ROW
    // Every turn is answered with a tag for the other bot, which Lark then delivers to it.
    for (let answered = 0; answered <= last; answered += 1) {
      await vi.waitFor(() => expect(h.fake.turns).toHaveLength(answered + 1))
      const { externalId } = h.fake.turns[answered]!
      const [from, to] = externalId.startsWith(APP_SCOUT) ? [SCOUT, PIP] : [PIP, SCOUT]
      h.outbox.rows.push({
        account: larkReplyAccount(from.app),
        deliveryId: `om_answer_${answered}`,
        conversation: { source: 'lark', externalId },
        sessionId: 'sess',
        epoch: 'ep_1',
        messageId: `m_${answered}`,
        queued: false,
        fill: {
          outcome: 'answered',
          answerDeliveryId: `om_answer_${answered}`,
          prose: `<@${to.seenByOther}> over to you`,
          filledAt: 1_700_000_000_000 + answered
        }
      })
      h.service.repliesFilled()
      await vi.waitFor(() => expect(h.outbox.rows).toHaveLength(0))
      await h.server.pushEvent(
        to.app,
        'im.message.receive_v1',
        cardFrom(from, to, {
          id: `om_answer_${answered}`,
          threadId: 'omt_om_kickoff',
          rootId: 'om_kickoff'
        })
      )
    }
    await personAsks(h, last + 2)
  })

  let chats = 0
  /** Message ids are never reused on Lark, while each fake server counts from the start. */
  const ownMessageIds = (h: Harness) => {
    h.server['msgCounter'] = 1000 * (chats += 1)
  }

  /** People ask Pip, who answers them in one message that tags Scout; returns the card Scout hears. */
  async function pipAnswersFor(
    asked: Record<string, string>,
    scout: BotMember[] = [],
    others: readonly string[] = []
  ) {
    const ids = Object.keys(asked)
    const h = await createTopicHarness(tracker, {
      messagesById: Object.fromEntries(
        ids.map((id) => [id, [{ message_id: id, sender: { id: asked[id], sender_type: 'user' } }]])
      )
    })
    ownMessageIds(h)
    h.bots[0]!.members = scout
    const pip = { botOpenId: PIP.self, botName: 'Pip' }
    await h.push(APP_PIP, { id: ids[0]!, text: '@_user_1 ask Scout', ...pip })
    await vi.waitFor(() => expect(h.fake.turns).toHaveLength(1))
    for (const id of [...ids, ...others]) {
      const own = others.includes(id)
      h.outbox.rows.push({
        account: larkReplyAccount(APP_PIP),
        deliveryId: id,
        conversation: { source: 'lark', externalId: h.fake.turns[0]!.externalId },
        sessionId: 'sess',
        epoch: 'ep_1',
        messageId: 'm_1',
        queued: false,
        fill: {
          outcome: 'answered',
          answerDeliveryId: own ? id : ids[0]!,
          prose: own ? 'done' : `<@${SCOUT.seenByOther}> ship it?`,
          filledAt: 1_700_000_000_000
        }
      })
    }
    h.service.repliesFilled()
    await vi.waitFor(() => expect(h.outbox.rows).toHaveLength(0))
    const id = h.server.ops.findLast((op) => op.kind === 'reply')!.messageId
    return { h, card: { id, threadId: 'omt_pip', rootId: ids[0]! } }
  }

  it('gives our own bot no more rights than the one person it answered', async () => {
    const stranger = await pipAnswersFor({ om_ask: 'ou_stranger' }, [allow(PIP, SCOUT)])
    await ask(stranger.h, stranger.card)
    const two = await pipAnswersFor({ om_ask: 'ou_owner_ada', om_more: 'ou_stranger' })
    await ask(two.h, two.card)
    const untagged = await pipAnswersFor({ om_ask: 'ou_owner_ada' })
    await ask(untagged.h, { ...untagged.card, mentions: [] })
    for (const { h } of [stranger, two, untagged]) {
      const replies = h.server.ops.filter((op) => op.kind === 'reply')
      expect(replies.map((op) => op.targetId)).toEqual([h === two.h ? 'om_more' : 'om_ask'])
      await h.push(APP_SCOUT, { id: 'om_marker', text: '@_user_1 still there?' })
      await vi.waitFor(() => expect(h.fake.turns.at(-1)?.asker?.text).toBe('still there?'))
      expect(h.fake.turns).toHaveLength(2)
    }
  })

  it('credits nobody when an answer to two people falls across two pages of unsent replies', async () => {
    const between = Array.from({ length: 49 }, (_, i) => `om_g${String(i).padStart(2, '0')}`)
    // Lark keeps one message for both pages, so the second page's credit is the one that would count.
    const asked = { om_first: 'ou_stranger', om_last: 'ou_owner_ada' }
    const { h } = await pipAnswersFor(asked, [], between)
    const cards = h.server.ops.filter((op) => op.content?.includes('ship it?'))
    expect(cards).toHaveLength(1)
    await ask(h, { id: cards[0]!.messageId, threadId: 'omt_pip', rootId: 'om_first' })
    await personAsks(h, 2)
  })
})

describe('whom a background report on Feishu/Lark tags another assistant for', () => {
  type Step = (chat: string) => void
  const turn =
    (at: number, ...ids: string[]): Step =>
    (chat) =>
      noteLarkTurn(chat, at, ids)
  const taken =
    (id: string): Step =>
    (chat) =>
      noteLarkRequest(chat, id)
  const report: Step = (externalId) =>
    noteLarkReport({
      conversation: { source: 'lark', externalId },
      turnId: 7,
      answerDeliveryId: 'ada'
    })

  // Crediting Ada with Sam's words would let Sam reach an assistant he may not ask.
  it.each<[string, Step[], string | undefined]>([
    ['Ada, alone in the chat', [turn(1, 'ada'), report], 'ada'],
    [
      'Ada, past a separate question',
      [turn(1, 'ada'), taken('sam'), turn(2, 'sam'), report],
      'ada'
    ],
    ['Ada, past one told late', [turn(1, 'ada'), report, turn(8, 'sam'), taken('sam')], 'ada'],
    ['nobody, a message not yet placed', [turn(1, 'ada'), report, taken('sam')], undefined],
    ['nobody, Sam joined the turn', [turn(1, 'ada'), taken('sam'), report], undefined],
    ['nobody, Sam was carried into it', [turn(1, 'ada', 'sam'), report], undefined],
    [
      'nobody, Sam joined, told late',
      [turn(1, 'ada'), turn(2, 'ada'), report, taken('sam')],
      undefined
    ]
  ])('%s', async (chat, steps, person) => {
    steps.forEach((step) => step(chat))
    const fill = { answerDeliveryId: 'report:7', turnStartedAt: 7 }
    const requests = larkRequests({ conversation: { source: 'lark', externalId: chat }, fill }, [
      'report:7'
    ])
    await sendOwnLarkAnswer({ appId: APP_SCOUT, botName: 'Scout', requests }, async () => chat)
    const post = {
      appId: APP_PIP,
      messageId: chat,
      chatId: 'oc_topic_grp',
      chatType: 'group',
      msgType: 'text',
      content: '',
      senderOpenId: SCOUT.seenByOther,
      senderType: 'bot',
      mentions: []
    }
    const heard = await asLarkAsker(post, {
      getMessage: async (messageId) => [
        { messageId, msgType: 'text', senderType: 'user', senderId: messageId }
      ]
    })
    expect(heard.writtenFor?.openId).toBe(person)
  })
})

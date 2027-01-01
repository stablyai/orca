import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectorAsker } from '#shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import type { ConnectorActionRequest } from '../../connector-cloud/connector-actions'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { handleBotItemAnswerDelivery, type BotItemAnswerDeps } from './bot-item-answer-admission'
import {
  handleBotItemAskPress,
  parseBotItemAskChoice,
  type BotItemAskPressDeps
} from './bot-item-ask-press'
import { botItemQuestionPairing } from '#shared/bots/items/bot-item-question-answers'
import { botItemAnswerWords } from '#shared/bots/items/bot-item-answer-lines'
import { botItemEventId } from '#shared/bots/items/bot-items'
import type { ConnectorItemAnswerDelivery } from '#shared/connector-item-ask-contract'
import { eventViewOf } from './bot-items-rows'
import { botItemQuestionPostId } from './bot-item-question-origin-card'
import type { BotItemBotActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'

const NOW = 1_800_000_000_000
const BOT_ACTOR: BotItemBotActor = { kind: 'bot', botId: 'b1', chatId: 'chat-1' }
const THREAD_LINK: ExternalConversationLink = {
  source: 'slack',
  externalId: 'T1:C9:1792.9:U5',
  sessionId: 'chat-1',
  paneKey: 'pane-1',
  agent: 'claude',
  bot: { kind: 'bot', botId: 'b1' },
  createdAt: NOW
}

const stores: BotItemsStore[] = []
const dbs: OrchestrationDb[] = []
const seams: ExternalConversationSeam[] = []
afterEach(() => {
  seams.splice(0).forEach((seam) => seam.dispose('connectors_disabled'))
  stores.splice(0).forEach((store) => store.dispose())
  dbs.splice(0).forEach((db) => db.close())
})

function askerOf(overrides: Partial<ConnectorAsker> = {}): ConnectorAsker {
  return {
    userId: 'U_OWNER',
    name: 'Brennan',
    role: 'owner',
    place: { kind: 'public_channel', id: 'C9' },
    text: 'Merge now',
    context: [],
    ...overrides
  }
}

function makeFixture(
  botId = 'b1',
  link: ExternalConversationLink = THREAD_LINK,
  options: { withSlackOrigin?: boolean } = {}
) {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const slackOrigin =
    options.withSlackOrigin === false
      ? undefined
      : {
          accountId: 'acct-owner',
          hostId: 'host-1',
          botId,
          rootChatId: 'chat-1',
          source: 'slack' as const,
          externalId: link.externalId
        }
  const { uid } = store.add(
    {
      ownerBotId: botId,
      chatId: 'chat-1',
      source: { kind: 'home', title: null },
      title: 'Fix flaky upload test',
      status: 'working',
      links: [],
      ...(slackOrigin ? { slackOrigin } : {})
    },
    { kind: 'bot', botId, chatId: 'chat-1' },
    NOW
  )
  const ask = (prompt = 'Merge the fix now or wait for CI?'): number => {
    store.set(
      uid,
      {
        status: 'needs_you',
        ask: {
          questions: [{ prompt, options: [{ label: 'Merge now' }, { label: 'Wait for CI' }] }]
        }
      },
      { kind: 'bot', botId, chatId: 'chat-1' },
      NOW
    )
    return store.get(uid)!.questionEvent!
  }
  const acts: ConnectorActionRequest[] = []
  const changed = vi.fn()
  const sendOwedMail = vi.fn()
  const botRecord = {
    paused: false,
    slack: null,
    members: [{ source: 'slack' as const, id: 'U_MEMBER', name: 'Sam', workspaceId: 'T1' }],
    shares: [
      {
        kind: 'account' as const,
        shareId: 's1',
        accountId: 'acct-alice',
        name: 'Alice',
        email: 'alice@example.com',
        addedAt: NOW,
        acceptedAt: NOW
      }
    ]
  }
  const deps: BotItemAskPressDeps = {
    linkOfChat: async (linkBotId, chatId) =>
      linkBotId === botId && chatId === 'chat-1' ? link : null,
    viewRows: async (uids) => store.viewRows(uids),
    itemSlackOrigin: async (itemUid) => store.itemSlackOrigin(itemUid),
    ownerCommentByRequest: async (itemUid, requestId) =>
      store.ownerCommentByRequest(itemUid, requestId),
    ownerComment: async (...args) => store.ownerComment(...args),
    bot: () => botRecord,
    hostAccountId: () => 'acct-owner',
    hostId: () => 'host-1',
    changed,
    sendOwedMail,
    act: async (request) => {
      acts.push(request)
      return { ok: true, value: { ok: true, result: {} } }
    },
    reply: async () => ({ ok: true, value: {} }),
    cloudFeatures: () => new Set(['actions']),
    signedOut: () => false,
    runningTurn: () => null,
    now: () => NOW + 1_000
  }
  const answerDeps: BotItemAnswerDeps = {
    accountId: () => 'acct-owner',
    hostId: () => 'host-1',
    bot: (id) => (id === botId ? botRecord : undefined),
    linkOfChat: deps.linkOfChat,
    get: async (itemUid) => store.get(itemUid),
    itemSlackOrigin: deps.itemSlackOrigin,
    events: async (itemUid, afterId, limit) => store.events(itemUid, afterId, limit),
    ownerCommentByRequest: deps.ownerCommentByRequest,
    ownerComment: deps.ownerComment,
    changed,
    sendOwedMail,
    now: () => NOW + 1_000
  }
  return { store, uid, ask, acts, changed, sendOwedMail, deps, answerDeps }
}

describe('parseBotItemAskChoice', () => {
  it('parses only strict item-ask:<uid>:<positiveInt> postIds with non-negative integer index', () => {
    expect(parseBotItemAskChoice({ postId: 'item-ask:u-1:42', index: 0 })).toEqual({
      uid: 'u-1',
      askEventId: 42,
      index: 0
    })
    expect(parseBotItemAskChoice(undefined)).toBeNull()
    expect(parseBotItemAskChoice({ postId: 'reply-123', index: 0 })).toBeNull()
    expect(parseBotItemAskChoice({ postId: 'item-ask::42', index: 0 })).toBeNull()
    expect(parseBotItemAskChoice({ postId: 'item-ask:u-1:0', index: 0 })).toBeNull()
    expect(parseBotItemAskChoice({ postId: 'item-ask:u-1:-3', index: 0 })).toBeNull()
    expect(parseBotItemAskChoice({ postId: 'item-ask:u-1:01', index: 0 })).toBeNull()
    expect(parseBotItemAskChoice({ postId: 'item-ask:u-1:42', index: -1 })).toBeNull()
    expect(parseBotItemAskChoice({ postId: 'item-ask:u-1:42', index: 1.5 })).toBeNull()
  })
})

describe('handleBotItemAskPress', () => {
  it('records one answer via ownerComment, moves item to working, and is idempotent on deliveryId redelivery', async () => {
    const { store, uid, ask, acts, changed, sendOwedMail, deps } = makeFixture()
    const askEventId = ask()
    const input = {
      botId: 'b1',
      link: THREAD_LINK,
      deliveryId: 'del-1',
      choice: { postId: botItemQuestionPostId(uid, askEventId), index: 1 },
      asker: askerOf({
        userId: 'U_ALICE',
        name: 'Alice',
        role: 'member',
        viaAccount: 'acct-alice'
      })
    }

    const first = await handleBotItemAskPress(deps, input)
    expect(first).toEqual({ outcome: 'accepted' })
    expect(store.get(uid)?.status).toBe('working')
    expect(store.get(uid)?.questionEvent).toBeNull()
    const comments = store.events(uid, 0, 50).filter((e) => e.kind === 'commented')
    expect(comments).toHaveLength(2) // ask + answer
    expect(comments[1]!.data.text).toBe('Wait for CI')
    expect(comments[1]!.data.requestId).toBe('del-1')
    expect(comments[1]!.actor).toEqual({
      kind: 'owner',
      person: { accountId: 'acct-alice', name: 'Alice' }
    })
    expect(acts).toHaveLength(0)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(sendOwedMail).toHaveBeenCalledTimes(1)

    // Redelivery of the exact same deliveryId after item moved to working: no double comment, no stale notice.
    const replay = await handleBotItemAskPress(deps, input)
    expect(replay).toEqual({ outcome: 'accepted' })
    expect(store.events(uid, 0, 50).filter((e) => e.kind === 'commented')).toHaveLength(2)
    expect(acts).toHaveLength(0)
  })

  it('rejects missing asker, Slack apps, unauthorized users, and presses from another thread of the same bot', async () => {
    const { store, uid, ask, acts, deps } = makeFixture('b1')
    const askEventId = ask()
    const choice = { postId: botItemQuestionPostId(uid, askEventId), index: 0 }

    // Missing asker, Slack app, unshared/unlisted guest, and another thread of the same bot
    for (const [deliveryId, link, asker] of [
      ['del-no-asker', THREAD_LINK, undefined],
      ['del-app', THREAD_LINK, askerOf({ userId: 'U_APP', role: 'owner', app: true })],
      ['del-guest', THREAD_LINK, askerOf({ userId: 'U_GUEST', name: 'Guest', role: 'member' })],
      [
        'del-other-thread',
        { ...THREAD_LINK, externalId: 'T1:C99:9999.1:U5', sessionId: 'chat-other' },
        askerOf()
      ]
    ] as const) {
      const res = await handleBotItemAskPress(deps, {
        botId: 'b1',
        link,
        deliveryId,
        choice,
        ...(asker ? { asker } : {})
      })
      expect(res?.outcome).toBe('refused')
    }
    expect(store.get(uid)?.status).toBe('needs_you')
    expect(acts).toHaveLength(0)

    // Authorized Who-can-ask Slack member (no viaAccount) succeeds with slack:<userId> attribution
    const memberRes = await handleBotItemAskPress(deps, {
      botId: 'b1',
      link: THREAD_LINK,
      deliveryId: 'del-member',
      choice,
      asker: askerOf({ userId: 'U_MEMBER', name: 'Sam', role: 'member' })
    })
    expect(memberRes).toEqual({ outcome: 'accepted' })
    expect(store.get(uid)?.status).toBe('working')
    const comments = store.events(uid, 0, 50).filter((e) => e.kind === 'commented')
    expect(comments[1]!.actor).toEqual({
      kind: 'owner',
      person: { accountId: 'slack:U_MEMBER', name: 'Sam' }
    })
  })

  it('refuses a View only person whose share through the team an older Orca left on the disk', async () => {
    const { store, uid, ask, deps } = makeFixture()
    const bot = deps.bot('b1')!
    const alice = bot.shares![0]!
    const leftOver = {
      ...bot,
      shares: [{ ...alice, shareId: 'team-key-alice' }],
      viewOnlyShares: [alice]
    }
    const res = await handleBotItemAskPress(
      { ...deps, bot: () => leftOver },
      {
        botId: 'b1',
        link: THREAD_LINK,
        deliveryId: 'del-view-only',
        choice: { postId: botItemQuestionPostId(uid, ask()), index: 0 },
        asker: askerOf({ userId: 'U_ALICE', role: 'member', viaAccount: 'acct-alice' })
      }
    )
    expect(res?.outcome).toBe('refused')
    expect(store.get(uid)?.status).toBe('needs_you')
  })
})

describe('handleBotItemAnswerDelivery', () => {
  function deliveryOf(
    uid: string,
    askEventId: number,
    overrides: Partial<ConnectorItemAnswerDelivery> = {}
  ): ConnectorItemAnswerDelivery {
    return {
      deliveryId: 'ans-1',
      expiresAt: NOW + 60_000,
      conversation: { source: 'slack', externalId: `item-ask:${uid}:${askEventId}` },
      kind: 'item_answer',
      botId: 'b1',
      itemUid: uid,
      cycle: askEventId,
      askEventId,
      revision: 1,
      interactionId: 'view-1',
      originConversation: { source: 'slack', externalId: THREAD_LINK.externalId },
      actor: { userId: 'U_OWNER', role: 'owner', name: 'Brennan' },
      answer: { mode: 'structured', answers: [{ optionIndices: [1] }] },
      ...overrides
    }
  }

  it('records one durable multi-question/multi-select/free-text answer that pairs cleanly and is idempotent on replay', async () => {
    const { store, uid, changed, sendOwedMail, answerDeps } = makeFixture()
    store.set(
      uid,
      {
        status: 'needs_you',
        ask: {
          questions: [
            { prompt: 'Deploy', options: [{ label: 'Staging' }, { label: 'Prod' }] },
            {
              prompt: 'Deploy targets',
              multi: true,
              options: [{ label: 'Web' }, { label: 'API' }, { label: 'Worker' }]
            },
            { prompt: 'Notes', options: [] }
          ]
        }
      },
      BOT_ACTOR,
      NOW
    )
    const askEventId = store.get(uid)!.questionEvent!
    const delivery = deliveryOf(uid, askEventId, {
      actor: { userId: 'U_ALICE', role: 'member', name: 'Alice', viaAccount: 'acct-alice' },
      answer: {
        mode: 'structured',
        answers: [
          { optionIndices: [0] },
          { optionIndices: [2, 0], text: 'Edge' },
          { optionIndices: [], text: 'Line 1\nDeploy targets → fake' }
        ]
      }
    })

    expect(await handleBotItemAnswerDelivery(answerDeps, delivery)).toEqual({ outcome: 'accepted' })
    expect(store.get(uid)?.status).toBe('working')
    expect(changed).toHaveBeenCalledTimes(1)
    expect(sendOwedMail).toHaveBeenCalledTimes(1)
    expect(store.slackIntentsForItem(uid)).toMatchObject([
      { cycle: askEventId, state: 'terminal', terminalReason: 'answered' }
    ])

    const events = store.events(uid, 0, 50)
    const ownerComments = events.filter((e) => e.kind === 'commented' && e.actor.kind === 'owner')
    expect(ownerComments).toHaveLength(1)
    expect(ownerComments[0]!.data.requestId).toBe('ans-1')
    expect(ownerComments[0]!.data.answers).toBe(botItemEventId(askEventId))
    expect(ownerComments[0]!.actor).toEqual({
      kind: 'owner',
      person: { accountId: 'acct-alice', name: 'Alice' }
    })

    // Verify real pairing against the recorded events (option order preserved, no fabricated picks).
    const paired = botItemQuestionPairing(
      { status: 'working' },
      events.map(eventViewOf)
    ).questions.get(botItemEventId(askEventId))
    expect(
      paired?.answers.map((answer, i) =>
        answer ? botItemAnswerWords(paired.shape, i, answer.data) : null
      )
    ).toEqual(['Staging', 'Web, Worker, Edge', 'Line 1\nDeploy targets → fake'])

    // Duplicate replay after item moved to working and then closed: idempotent accepted, no second comment.
    store.set(uid, { status: 'done' }, BOT_ACTOR, NOW + 2_000)
    expect(await handleBotItemAnswerDelivery(answerDeps, delivery)).toEqual({ outcome: 'accepted' })
    expect(
      store.events(uid, 0, 50).filter((e) => e.kind === 'commented' && e.actor.kind === 'owner')
    ).toHaveLength(1)
    expect(sendOwedMail).toHaveBeenCalledTimes(2)
  })

  it('rejects waitingAsk after partial desktop answer moves item to working and rejects stale cycle/re-ask', async () => {
    const { store, uid, answerDeps } = makeFixture()
    store.set(
      uid,
      {
        status: 'needs_you',
        ask: {
          questions: [
            { prompt: 'First?', options: [{ label: 'A' }, { label: 'B' }] },
            { prompt: 'Second?', options: [{ label: 'X' }, { label: 'Y' }] }
          ]
        }
      },
      BOT_ACTOR,
      NOW
    )
    const askEventId = store.get(uid)!.questionEvent!
    // Partial answer in desktop moves item to working while waitingAsk remains askEventId.
    store.ownerComment(uid, 'First? → A', { kind: 'owner' }, [], NOW + 100, 'desktop-partial')
    expect(store.get(uid)?.status).toBe('working')
    expect(store.slackIntentsForItem(uid)[0]?.terminalReason).toBe('continue_in_orca')

    const res = await handleBotItemAnswerDelivery(
      answerDeps,
      deliveryOf(uid, askEventId, {
        deliveryId: 'ans-after-partial',
        answer: { mode: 'structured', answers: [{ optionIndices: [0] }, { optionIndices: [1] }] }
      })
    )
    expect(res).toEqual({ outcome: 'refused', reason: 'stale_question' })
  })

  it('rejects stolen/unauthorized actors, account/host/origin mismatches, paused bot, and malformed answers', async () => {
    const { store, uid, ask, answerDeps } = makeFixture()
    const askEventId = ask()
    const base = deliveryOf(uid, askEventId)

    // Unauthorized member
    expect(
      await handleBotItemAnswerDelivery(answerDeps, {
        ...base,
        deliveryId: 'd-guest',
        actor: { userId: 'U_GUEST', role: 'member', name: 'Guest' }
      })
    ).toEqual({ outcome: 'refused', reason: 'unauthorized_actor' })

    // Owner role with foreign viaAccount
    expect(
      await handleBotItemAnswerDelivery(answerDeps, {
        ...base,
        deliveryId: 'd-foreign-via',
        actor: { userId: 'U_OWNER', role: 'owner', viaAccount: 'acct-other' }
      })
    ).toEqual({ outcome: 'refused', reason: 'unauthorized_actor' })

    // Account mismatch
    expect(
      await handleBotItemAnswerDelivery(
        { ...answerDeps, accountId: () => 'acct-different' },
        { ...base, deliveryId: 'd-acct' }
      )
    ).toEqual({ outcome: 'refused', reason: 'origin_mismatch' })

    // Host mismatch
    expect(
      await handleBotItemAnswerDelivery(
        { ...answerDeps, hostId: () => 'host-other' },
        { ...base, deliveryId: 'd-host' }
      )
    ).toEqual({ outcome: 'refused', reason: 'origin_mismatch' })

    // Origin conversation mismatch
    expect(
      await handleBotItemAnswerDelivery(answerDeps, {
        ...base,
        deliveryId: 'd-origin',
        originConversation: { source: 'slack', externalId: 'T1:C99:9999.1:U5' }
      })
    ).toEqual({ outcome: 'refused', reason: 'origin_mismatch' })

    // Muted link
    expect(
      await handleBotItemAnswerDelivery(
        { ...answerDeps, linkOfChat: async () => ({ ...THREAD_LINK, muted: true }) },
        { ...base, deliveryId: 'd-muted' }
      )
    ).toEqual({ outcome: 'refused', reason: 'origin_unlinked' })

    // Paused bot
    expect(
      await handleBotItemAnswerDelivery(
        { ...answerDeps, bot: () => ({ paused: true, slack: null, members: [], shares: [] }) },
        { ...base, deliveryId: 'd-paused' }
      )
    ).toEqual({ outcome: 'refused', reason: 'bot_paused' })

    // Malformed answers: prose for structured, both pick+text on single-select, out-of-range index
    expect(
      await handleBotItemAnswerDelivery(answerDeps, {
        ...base,
        deliveryId: 'd-prose-for-struct',
        answer: { mode: 'prose', text: 'Merge now' }
      })
    ).toEqual({ outcome: 'refused', reason: 'invalid_answer' })
    expect(
      await handleBotItemAnswerDelivery(answerDeps, {
        ...base,
        deliveryId: 'd-both-pick-and-text',
        answer: { mode: 'structured', answers: [{ optionIndices: [0], text: 'also text' }] }
      })
    ).toEqual({ outcome: 'refused', reason: 'invalid_answer' })
    expect(
      await handleBotItemAnswerDelivery(answerDeps, {
        ...base,
        deliveryId: 'd-oob-idx',
        answer: { mode: 'structured', answers: [{ optionIndices: [5] }] }
      })
    ).toEqual({ outcome: 'refused', reason: 'invalid_answer' })

    expect(store.get(uid)?.status).toBe('needs_you')
    expect(
      store.events(uid, 0, 50).filter((e) => e.kind === 'commented' && e.actor.kind === 'owner')
    ).toHaveLength(0)
  })
})

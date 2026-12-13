import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConnectorActionRequest } from '../connector-cloud/connector-actions'
import { connectorDeliveryUnits } from '../connector-cloud/connector-delivery-batches'
import { threadMuteStep } from '../connector-cloud/connector-thread-mute'
import { DeliveryReceipts } from '../external-conversations/external-conversation-delivery-receipts'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-links'
import { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  botItemAskStalePostId,
  botItemAskStaleText,
  handleBotItemAskPress,
  parseBotItemAskChoice,
  type BotItemAskPressDeps
} from './bot-item-ask-press'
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

function makeFixture(botId = 'b1', link: ExternalConversationLink = THREAD_LINK) {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: botId,
      chatId: 'chat-1',
      source: { kind: 'home', title: null },
      title: 'Fix flaky upload test',
      status: 'working',
      links: []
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
  const markedPressed: { uid: string; askEventId: number }[] = []
  const changed = vi.fn()
  const sendOwedMail = vi.fn()
  const deps: BotItemAskPressDeps = {
    enabled: true,
    linkOfChat: async (linkBotId, chatId) =>
      linkBotId === botId && chatId === 'chat-1' ? link : null,
    viewRows: async (uids) => store.viewRows(uids),
    ownerCommentByRequest: async (itemUid, requestId) =>
      store.ownerCommentByRequest(itemUid, requestId),
    ownerComment: async (...args) => store.ownerComment(...args),
    bot: () => ({
      slack: null,
      members: [{ source: 'slack', id: 'U_MEMBER', name: 'Sam', workspaceId: 'T1' }],
      shares: [
        {
          kind: 'account',
          shareId: 's1',
          accountId: 'acct-alice',
          name: 'Alice',
          email: 'alice@example.com',
          addedAt: NOW,
          acceptedAt: NOW
        }
      ]
    }),
    hostAccountId: () => 'acct-owner',
    markPressed: (itemUid, askEventId) => markedPressed.push({ uid: itemUid, askEventId }),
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
  return { store, uid, ask, acts, markedPressed, changed, sendOwedMail, deps }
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
    const { store, uid, ask, acts, markedPressed, changed, sendOwedMail, deps } = makeFixture()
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
    expect(markedPressed).toEqual([{ uid, askEventId }])
    expect(changed).toHaveBeenCalledTimes(1)
    expect(sendOwedMail).toHaveBeenCalledTimes(1)

    // Redelivery of the exact same deliveryId after item moved to working: no double comment, no stale notice.
    const replay = await handleBotItemAskPress(deps, input)
    expect(replay).toEqual({ outcome: 'accepted' })
    expect(store.events(uid, 0, 50).filter((e) => e.kind === 'commented')).toHaveLength(2)
    expect(acts).toHaveLength(0)
  })

  it('records nothing and posts one idempotent stale notice when the ask already moved on', async () => {
    const { store, uid, ask, acts, deps } = makeFixture()
    const firstAskId = ask('First question?')
    // Answered in Orca before Slack button press arrives.
    store.ownerComment(uid, 'Merge now', { kind: 'owner' }, [], NOW + 10, 'orca-1', firstAskId)

    const result = await handleBotItemAskPress(deps, {
      botId: 'b1',
      link: THREAD_LINK,
      deliveryId: 'del-stale-1',
      choice: { postId: botItemQuestionPostId(uid, firstAskId), index: 0 },
      asker: askerOf()
    })

    expect(result).toEqual({ outcome: 'accepted' })
    expect(store.events(uid, 0, 50).filter((e) => e.kind === 'commented')).toHaveLength(2)
    expect(acts).toHaveLength(1)
    expect(acts[0]).toMatchObject({
      botId: 'b1',
      verb: 'post',
      ref: 'slack:T1:C9:1792.9',
      turnFor: 'none',
      args: {
        postId: botItemAskStalePostId('del-stale-1'),
        text: botItemAskStaleText(store.get(uid)!.number)
      }
    })

    // With the default switch off, stale presses on already-posted cards accept quietly without posting.
    const { enabled: _enabled, ...defaultDeps } = deps
    const offResult = await handleBotItemAskPress(defaultDeps, {
      botId: 'b1',
      link: THREAD_LINK,
      deliveryId: 'del-stale-off',
      choice: { postId: botItemQuestionPostId(uid, firstAskId), index: 0 },
      asker: askerOf()
    })
    expect(offResult).toEqual({ outcome: 'accepted' })
    expect(acts).toHaveLength(1)
  })

  it('treats re-asked, closed, and out-of-range presses as stale without recording', async () => {
    const { store, uid, ask, acts, deps } = makeFixture()
    const firstAskId = ask('First?')
    const secondAskId = ask('Second?')

    // Old askEventId
    await handleBotItemAskPress(deps, {
      botId: 'b1',
      link: THREAD_LINK,
      deliveryId: 'del-reasked',
      choice: { postId: botItemQuestionPostId(uid, firstAskId), index: 0 },
      asker: askerOf()
    })
    // Out-of-range index on current ask
    await handleBotItemAskPress(deps, {
      botId: 'b1',
      link: THREAD_LINK,
      deliveryId: 'del-oob',
      choice: { postId: botItemQuestionPostId(uid, secondAskId), index: 9 },
      asker: askerOf()
    })
    // Closed item
    store.set(uid, { status: 'canceled', reason: 'No longer needed' }, BOT_ACTOR, NOW + 20)
    await handleBotItemAskPress(deps, {
      botId: 'b1',
      link: THREAD_LINK,
      deliveryId: 'del-canceled',
      choice: { postId: botItemQuestionPostId(uid, secondAskId), index: 0 },
      asker: askerOf()
    })

    const ownerComments = store
      .events(uid, 0, 50)
      .filter((e) => e.kind === 'commented' && e.actor.kind === 'owner')
    expect(ownerComments).toHaveLength(0)
    expect(acts).toMatchObject([
      { args: { postId: botItemAskStalePostId('del-reasked') } },
      { args: { postId: botItemAskStalePostId('del-oob') } },
      { args: { postId: botItemAskStalePostId('del-canceled') } }
    ])
  })

  it('ignores presses for another bot item uid without recording or leaking a stale notice', async () => {
    const { store, uid, ask, acts, deps } = makeFixture('other-bot')
    const askEventId = ask()

    const result = await handleBotItemAskPress(deps, {
      botId: 'b1',
      link: THREAD_LINK,
      deliveryId: 'del-other-bot',
      choice: { postId: botItemQuestionPostId(uid, askEventId), index: 0 },
      asker: askerOf()
    })

    expect(result).toEqual({ outcome: 'accepted' })
    expect(store.get(uid)?.status).toBe('needs_you')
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
      expect(res).toEqual({ outcome: 'accepted' })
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

  it('records choice presses and posts stale notices in top-level Slack DMs and DM threads, while refusing bare channels and unauthorized DM pressers', async () => {
    const dmLink: ExternalConversationLink = { ...THREAD_LINK, externalId: 'T1:D7:D7:U5' }
    const dmThreadLink: ExternalConversationLink = { ...THREAD_LINK, externalId: 'T1:D7:1792.9:U5' }

    for (const [link, expectedRef] of [
      [dmLink, 'slack:T1:D7'],
      [dmThreadLink, 'slack:T1:D7:1792.9']
    ] as const) {
      const { store, uid, ask, acts, markedPressed, changed, sendOwedMail, deps } = makeFixture(
        'b1',
        link
      )
      const askEventId = ask()
      const choice = { postId: botItemQuestionPostId(uid, askEventId), index: 0 }

      // Unauthorized presser in DM is rejected without recording or posting.
      const unauth = await handleBotItemAskPress(deps, {
        botId: 'b1',
        link,
        deliveryId: 'del-dm-guest',
        choice,
        asker: askerOf({
          userId: 'U_GUEST',
          name: 'Guest',
          role: 'member',
          place: { kind: 'direct_message', id: 'D7' }
        })
      })
      expect(unauth).toEqual({ outcome: 'accepted' })
      expect(store.get(uid)?.status).toBe('needs_you')
      expect(acts).toHaveLength(0)

      // Authorized owner press records deterministically via ownerComment.
      const pressed = await handleBotItemAskPress(deps, {
        botId: 'b1',
        link,
        deliveryId: 'del-dm-ok',
        choice,
        asker: askerOf({ place: { kind: 'direct_message', id: 'D7' } })
      })
      expect(pressed).toEqual({ outcome: 'accepted' })
      expect(store.get(uid)?.status).toBe('working')
      expect(markedPressed).toEqual([{ uid, askEventId }])
      expect(changed).toHaveBeenCalledTimes(1)
      expect(sendOwedMail).toHaveBeenCalledTimes(1)

      // Stale press posts notice to the DM or DM thread ref.
      const stale = await handleBotItemAskPress(deps, {
        botId: 'b1',
        link,
        deliveryId: 'del-dm-stale',
        choice,
        asker: askerOf({ place: { kind: 'direct_message', id: 'D7' } })
      })
      expect(stale).toEqual({ outcome: 'accepted' })
      expect(acts).toEqual([
        {
          botId: 'b1',
          verb: 'post',
          ref: expectedRef,
          turnFor: 'none',
          args: {
            postId: botItemAskStalePostId('del-dm-stale'),
            text: botItemAskStaleText(store.get(uid)!.number)
          }
        }
      ])
    }

    // Bare non-DM channel without threadTs is refused (returns null).
    const bareLink: ExternalConversationLink = { ...THREAD_LINK, externalId: 'T1:C9:C9:U5' }
    const bare = makeFixture('b1', bareLink)
    const bareAskId = bare.ask()
    expect(
      await handleBotItemAskPress(bare.deps, {
        botId: 'b1',
        link: bareLink,
        deliveryId: 'del-bare',
        choice: { postId: botItemQuestionPostId(bare.uid, bareAskId), index: 0 },
        asker: askerOf()
      })
    ).toBeNull()
  })
})

describe('ExternalConversationSeam + batching + mute integration', () => {
  function seamHarness(paused = false) {
    const { store, uid, ask, deps } = makeFixture('b1')
    const askEventId = ask()
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const meta = { externalConversations: [THREAD_LINK] }
    const linkStore: ExternalConversationLinkStore = {
      getRepos: () => [],
      getAllWorktreeMeta: () => ({ 'wt-1': meta }),
      getWorktreeMeta: (id: string) => (id === 'wt-1' ? meta : undefined),
      setWorktreeMeta: vi.fn()
    }
    const seam = new ExternalConversationSeam({
      store: linkStore,
      receipts: new DeliveryReceipts(() => db),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {}
    })
    seams.push(seam)
    const chatEnsure = vi.fn(async () => null)
    const host = {
      chat: {
        current: () => null,
        ensure: chatEnsure,
        onChanged: () => () => {}
      },
      bots: {
        refusal: () => (paused ? ('bot_paused' as const) : null),
        open: vi.fn(),
        workLinks: async () => [],
        pressItemAsk: (input: Parameters<typeof handleBotItemAskPress>[1]) =>
          handleBotItemAskPress(deps, input)
      }
    }
    return { store, uid, askEventId, seam, host, chatEnsure }
  }

  it('accepts item-ask choice press with no chat turn, while regular choice presses fall through to chat', async () => {
    const { store, uid, askEventId, seam, host, chatEnsure } = seamHarness()
    const key = { source: 'slack' as const, externalId: THREAD_LINK.externalId }

    const itemResult = await seam.send(host, key, 'del-item', {
      text: 'Merge now',
      asker: askerOf(),
      choice: { postId: botItemQuestionPostId(uid, askEventId), index: 0 }
    })
    expect(itemResult).toEqual({ outcome: 'accepted' })
    expect(store.get(uid)?.status).toBe('working')
    expect(chatEnsure).not.toHaveBeenCalled()

    // Non-item-ask choice press falls through to normal chat delivery.
    await seam.send(host, key, 'del-regular', {
      text: 'Option A',
      asker: askerOf(),
      choice: { postId: 'reply-999', index: 0 }
    })
    expect(chatEnsure).toHaveBeenCalledTimes(1)

    // Unlinked start delivery carrying an item-ask choice never opens a new chat turn.
    const unlinkedKey = { source: 'slack' as const, externalId: 'T1:C9:8888.8:U5' }
    const startResult = await seam.start(host, unlinkedKey, 'del-start-item', {
      agent: 'claude',
      target: { kind: 'bot', botId: 'b1' },
      prompt: 'Merge now',
      asker: askerOf(),
      choice: { postId: botItemQuestionPostId(uid, askEventId), index: 0 }
    })
    expect(startResult.initial).toEqual({ outcome: 'accepted' })
    expect(host.bots.open).not.toHaveBeenCalled()
    expect(chatEnsure).toHaveBeenCalledTimes(1)
  })

  it('refuses item-ask choice press when the bot is paused without recording', async () => {
    const { store, uid, askEventId, seam, host, chatEnsure } = seamHarness(true)
    const key = { source: 'slack' as const, externalId: THREAD_LINK.externalId }

    const result = await seam.send(host, key, 'del-paused', {
      text: 'Merge now',
      asker: askerOf(),
      choice: { postId: botItemQuestionPostId(uid, askEventId), index: 0 }
    })
    expect(result).toEqual({ outcome: 'refused', reason: 'bot_paused' })
    expect(store.get(uid)?.status).toBe('needs_you')
    expect(chatEnsure).not.toHaveBeenCalled()
  })

  it('never batches item-ask choice presses with adjacent sends and bypasses thread mute', () => {
    const conv = { source: 'slack' as const, externalId: THREAD_LINK.externalId }
    const base = {
      kind: 'send' as const,
      expiresAt: NOW + 60_000,
      conversation: conv,
      asker: askerOf()
    }
    const units = connectorDeliveryUnits(
      [
        { ...base, deliveryId: 'd1', text: 'hello' },
        {
          ...base,
          deliveryId: 'd2',
          text: 'Merge now',
          choice: { postId: 'item-ask:u1:6', index: 0 }
        },
        { ...base, deliveryId: 'd3', text: 'follow up' }
      ],
      () => false
    )
    expect(units).toHaveLength(3)
    expect('batch' in units[0]! && units[0].batch.map((d) => d.deliveryId)).toEqual(['d1'])
    expect('raw' in units[1]!).toBe(true)
    expect('batch' in units[2]! && units[2].batch.map((d) => d.deliveryId)).toEqual(['d3'])

    expect(
      threadMuteStep(true, {
        kind: 'send',
        choice: { postId: 'item-ask:u1:6', index: 0 }
      })
    ).toBe('send')
    expect(
      threadMuteStep(true, {
        kind: 'send',
        choice: { postId: 'reply-999', index: 0 }
      })
    ).toBe('silence')
  })
})

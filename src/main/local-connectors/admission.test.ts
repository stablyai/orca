import { describe, expect, it } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import {
  LocalConnectorAdmission,
  MAX_BOT_RELAYS,
  MAX_TEAMMATE_CONTEXT_LINES,
  NOTICE_COOLDOWN_MS
} from './admission'
import { LOCAL_CONNECTOR_CAPABILITIES } from './capabilities'
import { LOCAL_CHAT_ADAPTERS, type ChatAdapter } from './chat-adapter'

const BOT_BOT_ADAPTER: ChatAdapter = {
  source: 'lark',
  can: LOCAL_CONNECTOR_CAPABILITIES.lark,
  acceptsBotSenders: true
}

function makeBot(
  overrides: { paused?: boolean; members?: { id: string; workspaceId: string }[] } = {}
) {
  return makeTestBot({
    id: 'bot-scout',
    name: 'Scout',
    paused: overrides.paused ?? false,
    members: (overrides.members ?? [{ id: 'u-member', workspaceId: 'acct-1' }]).map((m) => ({
      id: m.id,
      name: m.id,
      source: 'lark' as const,
      workspaceId: m.workspaceId
    }))
  })
}

describe('LocalConnectorAdmission invariants', () => {
  it('stamps notice cooldown synchronously before any await and refuses stale release', async () => {
    let clock = 1_700_000_000_000
    const admission = new LocalConnectorAdmission(LOCAL_CHAT_ADAPTERS.lark, () => clock)
    const bot = makeBot()
    const msg = {
      accountId: 'acct-1',
      place: { kind: 'dm' as const, chatId: 'chat-stranger' },
      author: { id: 'u-stranger' },
      text: 'hello'
    }

    // Two concurrent arrivals before the first notice finishes sending produce only one notice.
    const first = admission.evaluate(bot, 'u-owner', msg)
    const second = admission.evaluate(bot, 'u-owner', msg)
    expect(first.kind).toBe('notice')
    expect(second).toEqual({ kind: 'ignore', reason: 'cooldown', noticeKind: 'not_allowed' })

    // Advance past cooldown and stamp a fresh notice; releasing the older stamp must not wipe it.
    clock += NOTICE_COOLDOWN_MS
    const third = admission.evaluate(bot, 'u-owner', msg)
    expect(third.kind).toBe('notice')
    if (first.kind === 'notice') {
      first.releaseNotice()
    }
    expect(admission.evaluate(bot, 'u-owner', msg)).toEqual({
      kind: 'ignore',
      reason: 'cooldown',
      noticeKind: 'not_allowed'
    })

    // Releasing the active stamp lets the next message retry immediately.
    if (third.kind === 'notice') {
      third.releaseNotice()
    }
    expect(admission.evaluate(bot, 'u-owner', msg).kind).toBe('notice')
  })

  it('drains teammate context synchronously before dispatch and restores idempotently in order on failure', () => {
    const admission = new LocalConnectorAdmission(LOCAL_CHAT_ADAPTERS.lark)
    const bot = makeBot()
    const thread = { kind: 'group' as const, chatId: 'grp-1', threadId: 'th-1' }

    const buffered = admission.evaluate(bot, 'u-owner', {
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-teammate', name: 'Nora' },
      text: 'node-b cpu spiked',
      bufferTeammate: true
    })
    expect(buffered).toEqual({ kind: 'ignore', reason: 'teammate_buffered' })

    // Non-dispatchable content and paused checks must not consume buffered teammate lines.
    const sticker = admission.evaluate(bot, 'u-owner', {
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-member' },
      text: null,
      hasContent: false,
      bufferTeammate: true
    })
    expect(sticker).toEqual({ kind: 'no_content', role: 'member' })

    // Two concurrent authorized messages: only the first receives the buffered lines.
    const first = admission.evaluate(bot, 'u-owner', {
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-member' },
      text: 'check node-b',
      bufferTeammate: true
    })
    const concurrent = admission.evaluate(bot, 'u-owner', {
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-owner' },
      text: 'also check logs',
      bufferTeammate: true
    })
    expect(first.kind).toBe('admit')
    expect(concurrent.kind).toBe('admit')
    if (first.kind !== 'admit' || concurrent.kind !== 'admit') {
      throw new Error('expected admit')
    }
    expect(first.teammateContext).toEqual([
      { userId: 'u-teammate', name: 'Nora', text: 'node-b cpu spiked' }
    ])
    expect(concurrent.teammateContext).toEqual([])

    // Another teammate line arrives while the first dispatch is in flight, then the first fails.
    admission.evaluate(bot, 'u-owner', {
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-teammate', name: 'Nora' },
      text: 'memory is at 95%',
      bufferTeammate: true
    })
    first.restoreTeammateContext()
    first.restoreTeammateContext() // idempotent

    const retry = admission.evaluate(bot, 'u-owner', {
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-member' },
      text: 'retry check',
      bufferTeammate: true
    })
    expect(retry.kind).toBe('admit')
    if (retry.kind === 'admit') {
      expect(retry.teammateContext).toEqual([
        { userId: 'u-teammate', name: 'Nora', text: 'node-b cpu spiked' },
        { userId: 'u-teammate', name: 'Nora', text: 'memory is at 95%' }
      ])
    }

    // Buffer is bounded to MAX_TEAMMATE_CONTEXT_LINES.
    for (let i = 0; i < MAX_TEAMMATE_CONTEXT_LINES + 5; i += 1) {
      admission.evaluate(bot, 'u-owner', {
        accountId: 'acct-1',
        place: thread,
        author: { id: 'u-teammate' },
        text: `line-${i}`,
        bufferTeammate: true
      })
    }
    const capped = admission.evaluate(bot, 'u-owner', {
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-owner' },
      text: 'summarize',
      bufferTeammate: true
    })
    expect(capped.kind).toBe('admit')
    if (capped.kind === 'admit') {
      expect(capped.teammateContext).toHaveLength(MAX_TEAMMATE_CONTEXT_LINES)
      expect(capped.teammateContext[0]?.text).toBe('line-5')
    }
  })

  it('enforces the 6-turn bot relay cap synchronously and resets on an admitted human turn', () => {
    const admission = new LocalConnectorAdmission(BOT_BOT_ADAPTER)
    const bot = makeBot()
    const thread = { kind: 'group' as const, chatId: 'grp-1', threadId: 'th-relay' }
    const botMsg = (n: number) => ({
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-other-bot', fromBot: true },
      text: `relay ${n}`,
      mentioned: true
    })

    for (let i = 1; i <= MAX_BOT_RELAYS; i += 1) {
      expect(admission.evaluate(bot, 'u-owner', botMsg(i)).kind).toBe('admit')
    }
    expect(admission.evaluate(bot, 'u-owner', botMsg(MAX_BOT_RELAYS + 1))).toEqual({
      kind: 'ignore',
      reason: 'relay_cap'
    })

    // Human turn resets the relay counter for that conversation.
    expect(
      admission.evaluate(bot, 'u-owner', {
        accountId: 'acct-1',
        place: thread,
        author: { id: 'u-owner' },
        text: 'continue'
      }).kind
    ).toBe('admit')
    expect(admission.evaluate(bot, 'u-owner', botMsg(1)).kind).toBe('admit')

    // Clearing acct-1 does not disturb acct-2.
    const otherThread = { kind: 'group' as const, chatId: 'grp-2', threadId: 'th-2' }
    for (let i = 1; i <= MAX_BOT_RELAYS; i += 1) {
      admission.evaluate(bot, 'u-owner', { ...botMsg(i), accountId: 'acct-2', place: otherThread })
    }
    admission.clearAccount('acct-1')
    expect(
      admission.evaluate(bot, 'u-owner', { ...botMsg(7), accountId: 'acct-2', place: otherThread })
    ).toEqual({ kind: 'ignore', reason: 'relay_cap' })
  })

  it('preserves ownerOnly silent rejection and bot_paused cooldown tag for iMessage', () => {
    let clock = 1_700_000_000_000
    const admission = new LocalConnectorAdmission(LOCAL_CHAT_ADAPTERS.imessage, () => clock)
    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      paused: false,
      members: [{ id: 'member@example.test', name: 'Dan', source: 'imessage', workspaceId: 'g1' }]
    })

    // Invited member and stranger are silently ignored without a not-allowed notice.
    expect(
      admission.evaluate(bot, 'owner@example.test', {
        accountId: 'g1',
        place: { kind: 'dm', chatId: 'imessage:g1' },
        author: { id: 'member@example.test' },
        text: 'hi'
      })
    ).toEqual({ kind: 'ignore', reason: 'ignored' })

    // Paused owner gets one notice, then a bot_paused-tagged cooldown ignore so the bridge still acks.
    const pausedBot = { ...bot, paused: true }
    const first = admission.evaluate(pausedBot, 'owner@example.test', {
      accountId: 'g1',
      place: { kind: 'dm', chatId: 'imessage:g1' },
      author: { id: 'owner@example.test' },
      text: 'run'
    })
    expect(first.kind).toBe('notice')
    const second = admission.evaluate(pausedBot, 'owner@example.test', {
      accountId: 'g1',
      place: { kind: 'dm', chatId: 'imessage:g1' },
      author: { id: 'owner@example.test' },
      text: 'run again'
    })
    expect(second).toEqual({ kind: 'ignore', reason: 'cooldown', noticeKind: 'bot_paused' })
    clock += NOTICE_COOLDOWN_MS
    expect(
      admission.evaluate(pausedBot, 'owner@example.test', {
        accountId: 'g1',
        place: { kind: 'dm', chatId: 'imessage:g1' },
        author: { id: 'owner@example.test' },
        text: 'after cooldown'
      }).kind
    ).toBe('notice')
  })
})

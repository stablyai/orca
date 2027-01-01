import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { BotItemsStore } from './bot-items-store'
import { botItemChangeMail } from './bot-items-mail-text'

const BOT_A = {
  id: 'bot-a',
  name: 'Builder Bot',
  folderWorkspaceId: 'ws-a',
  agent: 'codex' as const,
  paused: false,
  chatSessionId: '11111111-1111-4111-8111-111111111111',
  chatAgent: 'codex' as const
}
const BOT_B = {
  id: 'bot-b',
  name: 'Release Bot',
  folderWorkspaceId: 'ws-b',
  agent: 'codex' as const,
  paused: false,
  chatSessionId: '22222222-2222-4222-8222-222222222222',
  chatAgent: 'codex' as const
}

const ACTOR_A = { kind: 'bot', botId: BOT_A.id, chatId: BOT_A.chatSessionId } as const
const ACTOR_B = { kind: 'bot', botId: BOT_B.id, chatId: BOT_B.chatSessionId } as const
const OWNER = { kind: 'owner' } as const

describe('bot item reassignment', () => {
  const dirs: string[] = []
  const closers: (() => void)[] = []
  afterEach(() => {
    setStructuredAgentSessionHost(null)
    closers.splice(0).forEach((close) => close())
    dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
  })

  function openStore(): { store: BotItemsStore; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), 'orca-item-reassign-'))
    dirs.push(dir)
    const store = BotItemsStore.open(join(dir, 'bot-items.sqlite'))
    closers.push(() => store.dispose())
    return { store, dir }
  }

  function seedItem(store: BotItemsStore): string {
    const { uid } = store.add(
      {
        ownerBotId: BOT_A.id,
        chatId: BOT_A.chatSessionId,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Investigate flaky CI check',
        description: 'Fails intermittently on Linux.',
        doneMeans: 'Green across 3 runs.',
        status: 'working',
        links: [
          { kind: 'pr', ref: 'stablyai/orca#12345' },
          { kind: 'dispatch', ref: 'ctx_worker_1' },
          { kind: 'file', ref: 'report.md' }
        ]
      },
      ACTOR_A,
      1_000
    )
    store.comment(uid, 'Captured trace logs.', ACTOR_A, [], 2_000)
    return uid
  }

  it('reassigns between bots preserving links, comments, status and routing future mail to the new bot', () => {
    const { store } = openStore()
    const uid = seedItem(store)

    const outcome = store.reassign(
      uid,
      {
        kind: 'bot',
        botId: BOT_B.id,
        name: BOT_B.name,
        chatId: BOT_B.chatSessionId,
        source: { kind: 'home', title: 'Home Chat' }
      },
      OWNER,
      {
        note: 'Release team owns this check.',
        fromBotId: BOT_A.id,
        fromBotName: BOT_A.name,
        fromBotFolder: '/bots/a'
      },
      3_000
    )

    expect(outcome.eventId).not.toBeNull()
    expect(outcome.previousOwnerBotId).toBe(BOT_A.id)

    const updated = store.get(uid)!
    expect(updated.ownerBotId).toBe(BOT_B.id)
    expect(updated.chatId).toBe(BOT_B.chatSessionId)
    expect(updated.assigneeKind).toBeNull()
    expect(updated.status).toBe('working')
    expect(updated.description).toBe('Fails intermittently on Linux.')
    expect(updated.doneMeans).toBe('Green across 3 runs.')
    expect(store.links(uid).map((l) => `${l.kind}:${l.ref}`)).toEqual([
      `file:${resolve('/bots/a', 'report.md')}`,
      'dispatch:ctx_worker_1',
      'pr:stablyai/orca#12345'
    ])

    const events = store.events(uid, 0, 20)
    expect(events.map((e) => e.kind)).toEqual(['made', 'commented', 'reassigned'])
    expect(events.at(-1)?.data).toEqual({
      from: { kind: 'bot', botId: BOT_A.id, name: BOT_A.name },
      to: { kind: 'bot', botId: BOT_B.id, name: BOT_B.name },
      note: 'Release team owns this check.'
    })

    // Wake mail goes to the new bot with clear handoff context.
    const { mails } = store.owedMail(0)
    expect(mails).toHaveLength(1)
    expect(mails[0]!.ownerBotId).toBe(BOT_B.id)
    expect(mails[0]!.chatId).toBe(BOT_B.chatSessionId)
    const wakeText = botItemChangeMail(
      mails[0]!.changes,
      botWorkChoiceTexts(BOT_WORK_CHOICE_DEFAULTS)
    )
    expect(wakeText?.subject).toContain('reassigned it to you')
    expect(wakeText?.body).toContain('Release team owns this check.')
    expect(wakeText?.body).toContain('orca bot item show 1')
    store.markMailSent(mails[0]!.changes.map(({ event }) => event.id))

    // Old bot can no longer mutate the item; new bot can.
    expect(() => store.set(uid, { title: 'Nope' }, ACTOR_A)).toThrow(/belongs to another bot/)
    expect(
      store.comment(uid, 'Picked up by Release Bot.', ACTOR_B, [], 4_000).eventId
    ).not.toBeNull()

    // Subsequent owner comments route to the new bot, not the old bot.
    store.ownerComment(uid, 'Please prioritize today.', OWNER, [], 5_000)
    const followUp = store.owedMail(0).mails
    expect(followUp).toHaveLength(1)
    expect(followUp[0]!.ownerBotId).toBe(BOT_B.id)
    expect(followUp[0]!.chatId).toBe(BOT_B.chatSessionId)
  })

  it('names the sibling chat that asked, until that bot takes the item over in a chat', () => {
    const { store } = openStore()
    const uid = seedItem(store)
    const sibling = { ...ACTOR_A, chatId: '33333333-3333-4333-8333-333333333333' }
    const askingChat = () => store.get(uid, BOT_A.id)?.sibling
    store.set(uid, { status: 'needs_you', comment: 'Ship it?' }, ACTOR_A, 3_000)
    expect(askingChat()).toBeNull()
    store.set(uid, { status: 'needs_you', comment: 'Or wait for Monday?' }, sibling, 4_000)
    expect(store.get(uid)).toMatchObject({
      description: 'Fails intermittently on Linux.',
      doneMeans: 'Green across 3 runs.'
    })
    expect(store.get(uid, BOT_A.id)).toEqual({
      chatId: BOT_A.chatSessionId,
      sibling: sibling.chatId
    })
    expect(store.get(uid, BOT_B.id)).toBeNull()
    const next = '44444444-4444-4444-8444-444444444444'
    store.reassign(
      uid,
      { kind: 'bot', botId: BOT_A.id, chatId: next, name: null },
      ACTOR_A,
      {},
      5_000
    )
    expect(store.get(uid, BOT_A.id)).toEqual({ chatId: next, sibling: null })
  })

  it('suppresses duplicate owed wake mail when suppressMail is set on a same-bot chat handover', () => {
    const { store } = openStore()
    const uid = seedItem(store)
    const targetChat = '55555555-5555-4555-8555-555555555555'

    const outcome = store.reassign(
      uid,
      {
        kind: 'bot',
        botId: BOT_A.id,
        name: BOT_A.name,
        chatId: targetChat,
        source: { kind: 'chat', title: 'Architecture' }
      },
      ACTOR_A,
      {
        note: 'Handed over from Home Chat to Architecture.',
        fromBotId: BOT_A.id,
        fromBotName: BOT_A.name,
        suppressMail: true
      },
      3_000
    )

    expect(outcome.eventId).not.toBeNull()
    expect(store.get(uid)?.chatId).toBe(targetChat)
    expect(store.owedMail(0).mails).toHaveLength(0)
    expect(store.events(uid, 0, 20).at(-1)).toMatchObject({
      kind: 'reassigned',
      data: { note: 'Handed over from Home Chat to Architecture.' }
    })
  })

  it('refuses to overwrite when expectedChatId no longer matches after a concurrent move', () => {
    const { store } = openStore()
    const uid = seedItem(store)
    const chatB = '55555555-5555-4555-8555-555555555555'
    const chatC = '66666666-6666-4666-8666-666666666666'

    // Another actor moves the item to chat C before the handover finishes.
    store.reassign(
      uid,
      { kind: 'bot', botId: BOT_A.id, name: BOT_A.name, chatId: chatC },
      ACTOR_A,
      {},
      3_000
    )
    expect(store.get(uid)?.chatId).toBe(chatC)

    // Handover's guarded reassign must fail with item_changed and preserve chat C.
    expect(() =>
      store.reassign(
        uid,
        { kind: 'bot', botId: BOT_A.id, name: BOT_A.name, chatId: chatB },
        ACTOR_A,
        {
          expectedChatId: BOT_A.chatSessionId,
          fromBotId: BOT_A.id,
          suppressMail: true
        },
        4_000
      )
    ).toThrow(/moved to another chat or owner/i)
    expect(store.get(uid)?.chatId).toBe(chatC)

    // Moving the item to the owner also blocks a guarded chat transfer.
    store.reassign(uid, { kind: 'owner' }, OWNER, {}, 5_000)
    expect(() =>
      store.reassign(
        uid,
        { kind: 'bot', botId: BOT_A.id, name: BOT_A.name, chatId: chatB },
        ACTOR_A,
        {
          expectedChatId: chatC,
          fromBotId: BOT_A.id,
          suppressMail: true
        },
        6_000
      )
    ).toThrow(/moved to another chat or owner/i)
    expect(store.get(uid)?.assigneeKind).toBe('owner')
  })

  it('recovers an already-committed reassign for the same idempotencyKey without crediting another actors move', () => {
    const { store } = openStore()
    const uid = seedItem(store)
    const chatB = '55555555-5555-4555-8555-555555555555'
    const opKey = '1700000000000-0123456789abcdef0123456789abcdef'

    // First call commits the move A -> B under opKey.
    const first = store.reassign(
      uid,
      { kind: 'bot', botId: BOT_A.id, name: BOT_A.name, chatId: chatB },
      ACTOR_A,
      {
        expectedChatId: BOT_A.chatSessionId,
        idempotencyKey: opKey,
        fromBotId: BOT_A.id,
        suppressMail: true
      },
      3_000
    )
    expect(first.eventId).not.toBeNull()
    expect(store.get(uid)?.chatId).toBe(chatB)

    // Replaying the same opKey with expectedChatId A recovers the committed eventId without duplicating events.
    const replayed = store.reassign(
      uid,
      { kind: 'bot', botId: BOT_A.id, name: BOT_A.name, chatId: chatB },
      ACTOR_A,
      {
        expectedChatId: BOT_A.chatSessionId,
        idempotencyKey: opKey,
        fromBotId: BOT_A.id,
        suppressMail: true
      },
      4_000
    )
    expect(replayed.eventId).toBe(first.eventId)
    expect(replayed.replayed).toBe(true)
    expect(store.events(uid, 0, 20).filter((e) => e.kind === 'reassigned')).toHaveLength(1)

    // Independent move from A -> B by another actor (no matching opKey) must still fail expectedChatId.
    const uid2 = seedItem(store)
    store.reassign(
      uid2,
      { kind: 'bot', botId: BOT_A.id, name: BOT_A.name, chatId: chatB },
      ACTOR_A,
      {},
      5_000
    )
    expect(() =>
      store.reassign(
        uid2,
        { kind: 'bot', botId: BOT_A.id, name: BOT_A.name, chatId: chatB },
        ACTOR_A,
        {
          expectedChatId: BOT_A.chatSessionId,
          idempotencyKey: '1700000000001-fedcba9876543210fedcba9876543210',
          fromBotId: BOT_A.id,
          suppressMail: true
        },
        6_000
      )
    ).toThrow(/moved to another chat or owner/i)
  })
})

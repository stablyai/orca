// What a Telegram chat receives from the reply outbox: each answer once, to the right message and chat.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  JournalConnectorReplyOutcome,
  JournalConnectorReplyRow
} from '#shared/agent-session/journal/journal-connector-reply'
import { BotSchema, type Bot } from '#shared/bot-types'
import { installLocalItemCards, type LocalItemCards } from '../bots/items/bot-item-local-cards'
import { postToLocalResultPlace } from '../bots/runs/bot-result-place'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { telegramReplyAccount } from './telegram-bridge-delivery'
import { sendTelegramFiles } from './telegram-outbound-files'
import {
  drainTelegramOutboxForBot,
  TelegramAnswerProgress,
  type TelegramFinishedSlot
} from './telegram-reply-drain'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '100001001'
const TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const NOW = 1_700_000_100_000
const DM = `telegram:${BOT_ID}:500001:dm`

const bot: Bot = BotSchema.parse({
  id: 'bot-scout',
  name: 'Scout',
  hostId: 'local',
  folder: 'scout',
  folderWorkspaceId: 'ws-scout',
  agent: 'codex',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  createdAt: NOW,
  updatedAt: NOW
})

function row(
  deliveryId: string,
  answerDeliveryId: string,
  prose: string,
  externalId = DM,
  outcome: JournalConnectorReplyOutcome = 'answered',
  toolsRan?: true
): JournalConnectorReplyRow {
  return {
    account: telegramReplyAccount(BOT_ID),
    deliveryId,
    conversation: { source: 'telegram', externalId },
    sessionId: 's-1',
    epoch: 'e-1',
    messageId: `m-${deliveryId}`,
    queued: false,
    fill: { answerDeliveryId, outcome, prose, ...(toolsRan ? { toolsRan } : {}), filledAt: NOW }
  }
}
const replyTarget = (p: unknown): number | undefined =>
  typeof p === 'object' && p !== null && 'message_id' in p && typeof p.message_id === 'number'
    ? p.message_id
    : undefined

/** Owed rows in delivery id order, paged as the journal pages them. */
function memoryJournal(rows: JournalConnectorReplyRow[]) {
  const sentIds: string[] = []
  const journal: ConnectorReplyJournal = {
    read: async () => [],
    fillOutcomes: async () => false,
    readOwed: async (_account, after, limit) =>
      rows
        .filter((r) => !sentIds.includes(r.deliveryId))
        .sort((a, b) => a.deliveryId.localeCompare(b.deliveryId))
        .filter((r) => after === null || r.deliveryId > after)
        .slice(0, limit),
    sent: async (keys) => {
      sentIds.push(...keys.map((k) => k.deliveryId))
    }
  }
  return { journal, rows, sentIds }
}

describe('Telegram reply drain', () => {
  const cleanups: (() => Promise<void> | void)[] = []
  afterEach(() => Promise.all(cleanups.splice(0).map((fn) => fn())).then(() => undefined))

  async function harness() {
    const fake = new FakeTelegramServer()
    const apiBaseUrl = await fake.start()
    fake.registerBot(TOKEN, { id: Number(BOT_ID), is_bot: true, first_name: 'Scout' })
    const dir = mkdtempSync(join(tmpdir(), 'telegram-reply-drain-'))
    cleanups.push(
      () => fake.close(),
      () => rmSync(dir, { recursive: true, force: true })
    )
    const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl })
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    const posts = () =>
      fake.recordedCalls
        .filter((c) => c.method === 'sendMessage' || c.method === 'sendDocument')
        .map((c) => ({
          chatId: Number(c.body.chat_id),
          text: String(c.body.text ?? ''),
          replyTo: replyTarget(c.body.reply_parameters)
        }))
    const calls = (method: string) => fake.recordedCalls.filter((c) => c.method === method)
    return { fake, client, stateStore, posts, calls }
  }

  const drain = (
    h: Awaited<ReturnType<typeof harness>>,
    journal: ConnectorReplyJournal,
    extra: {
      progress?: TelegramAnswerProgress
      getInstallationId?: (id: string) => string | undefined
      finishSlot?: (id: string, ids: readonly string[]) => Promise<TelegramFinishedSlot | undefined>
      onRetryAfter?: (delayMs: number) => void
      getBot?: () => Bot
    } = {}
  ) =>
    drainTelegramOutboxForBot({
      journal,
      telegramBotId: BOT_ID,
      getInstallationId: extra.getInstallationId,
      client: h.client,
      stateStore: h.stateStore,
      getBot: extra.getBot ?? (() => bot),
      finishSlot: extra.finishSlot ?? (async () => undefined),
      progress: extra.progress ?? new TelegramAnswerProgress(),
      onRetryAfter: extra.onRetryAfter ?? (() => {}),
      now: () => NOW
    })

  it('never remembers a post for the bot its account moved to while it was on its way', async () => {
    const h = await harness()
    const { journal, rows, sentIds } = memoryJournal([row('post:1', 'post:1', 'For Scout only.')])
    let owner = bot
    const send = h.client.sendMessage.bind(h.client)
    vi.spyOn(h.client, 'sendMessage').mockImplementationOnce(async (...args) => {
      owner = { ...bot, id: 'bot-pip' }
      return send(...args)
    })
    await drain(h, journal, { getBot: () => owner })
    owner = bot
    rows.push(row('post:2', 'post:2', 'Does Friday work?'))
    await drain(h, journal, { getBot: () => owner })

    expect(sentIds).toEqual(['post:1', 'post:2'])
    expect(h.stateStore.postsBefore(BOT_ID, 500001, 10_000)).toMatchObject([
      { botId: 'bot-scout', text: 'Does Friday work?' }
    ])
  })

  it('frees a waiting question card only once the reply is off the outbox, a quiet one too', async () => {
    const h = await harness()
    const { journal, sentIds } = memoryJournal([
      row('d-1', 'a-1', 'On it.'),
      row('d-2', 'a-2', '', DM, 'quiet')
    ])
    const freed: string[][] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the drain calls only this.
    installLocalItemCards({
      each: () => {},
      replySent: (account: string, id: string) => freed.push([account, id, ...sentIds])
    } as unknown as LocalItemCards)
    cleanups.push(() => installLocalItemCards(null))
    await drain(h, journal)
    expect(freed).toEqual([
      [telegramReplyAccount(BOT_ID), DM, 'd-1'],
      [telegramReplyAccount(BOT_ID), DM, 'd-1', 'd-2']
    ])
  })

  it("tells a run what became of its result, and follows a group's new id", async () => {
    const h = await harness()
    const rows: JournalConnectorReplyRow[] = []
    const { journal } = memoryJournal(rows)
    journal.enqueueFilled = async ({ deliveryId, conversation, prose }) => {
      rows.push(row(deliveryId, deliveryId, prose, conversation.externalId))
      return true
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the reply journal is read.
    setStructuredAgentSessionHost({
      deps: { store: { connectorReplies: () => journal } }
    } as never)
    cleanups.push(() => setStructuredAgentSessionHost(null))
    let retries = 0
    const wake = () => void drain(h, journal, { onRetryAfter: () => (retries += 1) && wake() })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the parts a local post reads.
    const runtime = {
      parts: {
        bots: { telegramHost: { repliesFilled: wake } },
        chatHost: { ensureStructuredAgentSessionHost: async () => {} }
      }
    } as unknown as Parameters<typeof postToLocalResultPlace>[0]
    const linked = { ...bot, telegramBots: [{ telegramBotId: BOT_ID, botUsername: 'scout' }] }
    const ref = `telegram:${BOT_ID}:-1001`
    const post = (postId: string, text = 'Report', from: Bot = linked) =>
      postToLocalResultPlace(
        runtime,
        from,
        { channel: ref, ref },
        { postId, text, sessionId: 's-1' },
        async () => null
      )
    const fault = (status: number, description: string, migrateToChatId?: number) =>
      h.fake.injectNextError(TOKEN, 'sendMessage', {
        status,
        errorCode: status,
        description,
        ...(migrateToChatId ? { migrateToChatId } : {})
      })

    fault(400, 'Bad Request: not enough rights to send text messages to the chat')
    expect((await post('run-1'))?.error).toContain("can't post in that group")
    fault(503, 'x')
    expect(await post('run-2')).toEqual({})
    expect(retries).toBe(1)
    fault(400, 'Bad Request: group chat was upgraded to a supergroup chat', -100999)
    expect(await post('run-3')).toEqual({})
    expect(h.posts().map((p) => p.chatId)).toEqual([-1001, -1001, -1001, -1001, -100999])
    // A result longer than one cloud answer arrives whole.
    expect(await post('run-4', 'x'.repeat(20_000))).toEqual({})
    expect(rows.at(-1)?.fill?.prose).toHaveLength(20_000)
    // The connection belongs to another assistant by now.
    expect((await post('run-5', 'Report', bot))?.error).toContain("isn't connected")
    expect(rows).toHaveLength(4)
    // Telegram took the first part of this one only.
    const paused = vi.spyOn(h.client, 'sendMessageWithHtmlFallback')
    paused.mockImplementationOnce(async () => {
      fault(403, 'Forbidden: bot was kicked from the group chat')
      return { message_id: 1, date: 1, chat: { id: -1001, type: 'group' } }
    })
    expect((await post('run-6', 'word '.repeat(1_200)))?.error).toContain('Only its first part')
  })

  // Else a late reply to somebody else's message with that number wakes this conversation.
  it('keeps the number of a post that went to the new group out of the old conversation', async () => {
    const h = await harness()
    const conversationId = `telegram:${BOT_ID}:-1001:chain:70`
    const chain = {
      botId: bot.id,
      chatId: -1001,
      kind: 'chain' as const,
      rootMessageId: 70,
      updatedAt: NOW
    }
    await h.stateStore.bindThread(BOT_ID, { ...chain, conversationId, messageIds: [70] })
    const noted = () => h.stateStore.findThreadByReply(BOT_ID, -1001, 70)?.messageIds
    const moves = (method: string) =>
      h.fake.injectNextError(TOKEN, method, {
        status: 400,
        errorCode: 400,
        description: 'Bad Request: group chat was upgraded to a supergroup chat',
        migrateToChatId: -100999
      })
    const path = join(tmpdir(), `telegram-moved-${process.pid}.txt`)
    writeFileSync(path, 'notes')
    cleanups.push(() => rmSync(path, { force: true }))
    const sendFile = () =>
      sendTelegramFiles(
        { stateStore: h.stateStore, getClient: () => h.client },
        async () => undefined,
        conversationId,
        [{ path, name: 'notes.txt', isImage: false }]
      )

    moves('sendMessage')
    await drain(h, memoryJournal([row('d-1', 'a-1', 'Done', conversationId)]).journal)
    moves('sendDocument')
    await drain(h, memoryJournal([row('d-2', 'a-2', 'x'.repeat(60_000), conversationId)]).journal)
    moves('sendDocument')
    expect(await sendFile()).toEqual({ sent: 1 })
    expect(h.posts().map((p) => p.chatId)).toEqual([-1001, -100999, -1001, -100999, -1001, -100999])
    expect(noted()).toEqual([70])
    // Where the group did not move, a reply to the post goes on with its conversation.
    await sendFile()
    expect(noted()).toHaveLength(2)
  })

  it('writes a line of Orca’s own in italics, and the bot’s words as they are', async () => {
    const h = await harness()
    const note = row('d-1', 'a-1', 'Context cleared')
    const said = row('d-2', 'a-2', 'Context cleared')
    await drain(
      h,
      memoryJournal([{ ...note, fill: { ...note.fill!, turnStartedAt: 0 } }, said]).journal
    )
    expect(h.posts().map((p) => p.text)).toEqual(['<i>Context cleared</i>', 'Context cleared'])
  })

  it('recovers a moved choice from disk without posting either chunk twice in the new group', async () => {
    const h = await harness()
    const externalId = `telegram:${BOT_ID}:-1001:chain:70`
    const reply = row('d-1', 'a-1', `${'word '.repeat(700)}\n\n${'last '.repeat(700)}`, externalId)
    reply.fill!.choices = ['Yes', 'No']
    const { journal, sentIds } = memoryJournal([reply])
    const extra = { getInstallationId: () => 'active-installation' }
    h.fake.injectNextError(TOKEN, 'editMessageReplyMarkup', {
      status: 400,
      errorCode: 400,
      description: 'group chat was upgraded to a supergroup chat',
      migrateToChatId: -100999
    })
    h.fake.injectNextError(TOKEN, 'editMessageReplyMarkup', {
      status: 503,
      errorCode: 503,
      description: 'Unavailable'
    })
    await drain(h, journal, extra)
    expect(sentIds).toEqual([])
    const stateStore = new TelegramStateStore(h.stateStore.path)
    await drain({ ...h, stateStore }, journal, extra)
    expect(sentIds).toEqual(['d-1'])
    expect(h.posts()).toMatchObject([
      { chatId: -1001, replyTo: 70, text: expect.stringMatching(/^word /) },
      { chatId: -1001, text: expect.stringMatching(/^last /) },
      { chatId: -100999, replyTo: undefined, text: expect.stringMatching(/^last /) }
    ])
    expect(stateStore.getAnswerProgress(BOT_ID, `${externalId}\0a-1`)?.choice).toMatchObject({
      externalId,
      bindingId: 'active-installation',
      chatId: -100999,
      messageId: 1002
    })
    expect(
      h.calls('editMessageReplyMarkup').map(({ body }) => [body.chat_id, body.message_id])
    ).toEqual([
      [-1001, 1001],
      [-100999, 1002],
      [-100999, 1002]
    ])
  })

  it('posts an answer whose rows span pages once, and every page’s answers', async () => {
    const h = await harness()
    const rows = Array.from({ length: 49 }, (_, i) =>
      row(`d-${String(i).padStart(3, '0')}`, `a-${i}`, `Answer ${i}`)
    )
    // One answer to three messages, straddling the first page's edge, then more past it.
    rows.push(row('d-049', 'a-shared', 'Shared answer'), row('d-050', 'a-shared', 'Shared answer'))
    rows.push(row('d-051', 'a-shared', 'Shared answer'), row('d-052', 'a-last', 'Last answer'))
    const m = memoryJournal(rows)
    await drain(h, m.journal)
    const texts = h.posts().map((p) => p.text)
    expect(texts.filter((t) => t === 'Shared answer')).toHaveLength(1)
    expect(texts).toContain('Last answer')
    expect(texts).toHaveLength(51)
    expect(m.sentIds).toHaveLength(53)
  })

  it.each([
    [DM, undefined],
    // Nothing saved knows this chain's topic, as after a restart that lost its thread.
    [`telegram:${BOT_ID}:-1001:chain:7:40`, 40]
  ])('resumes a long answer in %s at the first chunk not taken', async (externalId, topic) => {
    const h = await harness()
    const para = (tag: string) => `${tag} ${'word '.repeat(700)}`.trim()
    const prose = [para('alpha'), para('bravo'), para('charlie')].join('\n\n')
    const progress = new TelegramAnswerProgress()
    const m = memoryJournal([row('d-1', 'a-1', prose, externalId)])
    // The first chunk goes through, the second fails once.
    let calls = 0
    const send = h.client.sendMessageWithHtmlFallback.bind(h.client)
    h.client.sendMessageWithHtmlFallback = async (params) => {
      calls += 1
      if (calls === 2) {
        throw new Error('socket hang up')
      }
      return await send(params)
    }
    await drain(h, m.journal, { progress })
    expect(m.sentIds).toEqual([])
    await drain(h, m.journal, { progress })
    const starts = h.posts().map((p) => p.text.split(' ')[0])
    expect(starts).toEqual(['alpha', 'bravo', 'charlie'])
    const topics = h.calls('sendMessage').map(({ body }) => body.message_thread_id)
    expect(topics).toEqual([topic, topic, topic])
    expect(m.sentIds).toEqual(['d-1'])
  })

  it.each([
    ['> | Owner | Deadline |\n> | --- | --- |\n> |   |   |', 'Owner'],
    ['>', '&gt;'],
    ['```\n```', '```']
  ])('sends the reply %j instead of only marking it sent', async (prose, shown) => {
    const h = await harness()
    const m = memoryJournal([row('d-1', 'a-1', prose)])
    await drain(h, m.journal)
    expect(h.posts().map((p) => p.text)).toEqual([expect.stringContaining(shown)])
    expect(m.sentIds).toEqual(['d-1'])
  })

  it("sends no part of a login token that lies across two of an answer's posts", async () => {
    const h = await harness()
    const token = [`eyJ${'FAKEheader1'}`, 'FAKEpayload2'.repeat(20), 'FAKEsignature3'].join('.')
    const prose = `${'x'.repeat(4000)} ${token} ${'y'.repeat(4000)}`
    await drain(h, memoryJournal([row('d-1', 'a-1', prose)]).journal)
    const texts = h.posts().map((p) => p.text)
    expect(texts.length).toBeGreaterThan(1)
    expect(texts.join('')).toContain('[login token removed]')
    expect(texts.join('')).not.toContain('FAKE')
  })

  it('reads again after a running drain when a reply is filled meanwhile', async () => {
    const h = await harness()
    const m = memoryJournal([row('d-1', 'a-1', 'First answer')])
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const readOwed = m.journal.readOwed
    let reads = 0
    const journal: ConnectorReplyJournal = {
      ...m.journal,
      readOwed: async (...args) => {
        const page = await readOwed(...args)
        reads += 1
        if (reads === 1) {
          await held
        }
        return page
      }
    }
    const bridge = new TelegramBridge({
      seam: () => null,
      host: () => ({}),
      stateStore: h.stateStore,
      getClient: () => h.client,
      listConnectedBotIds: () => [BOT_ID],
      getBotForTelegramId: () => bot,
      replyJournal: () => journal,
      now: () => NOW
    })
    const running = bridge.drainReplies(BOT_ID)
    m.rows.push(row('d-2', 'a-2', 'Second answer'))
    const woken = bridge.drainReplies(BOT_ID)
    release()
    await Promise.all([running, woken])
    expect(h.posts().map((p) => p.text)).toEqual(['First answer', 'Second answer'])
  })

  // Else the card changes or answers somebody else's message with that number in the new group.
  it.each(['noted', 'only in the refusal'])(
    'follows a moved group with an item card and leaves its old message: %s',
    async (known) => {
      const h = await harness()
      const conversationId = `telegram:${BOT_ID}:-1001:chain:70`
      const chain = { botId: bot.id, chatId: -1001, kind: 'chain' as const, rootMessageId: 70 }
      const thread = { ...chain, conversationId, messageIds: [70], updatedAt: NOW }
      await h.stateStore.bindThread(BOT_ID, thread)
      const bridge = new TelegramBridge({
        seam: () => null,
        host: () => ({}),
        stateStore: h.stateStore,
        getClient: () => h.client,
        listConnectedBotIds: () => [BOT_ID],
        getBotForTelegramId: () => bot,
        replyJournal: () => memoryJournal([]).journal,
        now: () => NOW
      })
      const isNoted = known === 'noted'
      const refuses = (method: string) =>
        isNoted ||
        h.fake.injectNextError(TOKEN, method, {
          status: 400,
          errorCode: 400,
          description: 'Bad Request: group chat was upgraded to a supergroup chat',
          migrateToChatId: -100999
        })
      if (isNoted) {
        await h.stateStore.migrateChat(BOT_ID, -1001, -100999)
      }
      const card = { key: 'k', title: 'Notes', body: 'Which week?', options: [] }
      const closed = { ...card, closed: { how: 'answeredInOrca' as const } }
      const edits = () =>
        h
          .calls('editMessageText')
          .map(({ body }) => `${String(body.chat_id)}/${String(body.message_id)}`)
      const first = isNoted ? [] : [{ chatId: -1001, replyTo: 70 }]
      const second = { chatId: -100999, replyTo: undefined }

      refuses('sendMessage')
      const ref = (await bridge.putItemCard(conversationId, card))!
      expect(ref).toMatch(/^-100999\/\d+$/)
      expect(await bridge.putItemCard(conversationId, { ...card, body: 'Which day?' }, ref)).toBe(
        ref
      )
      expect(await bridge.putItemCard(conversationId, closed, ref)).toBe(ref)
      expect(edits()).toEqual([ref, ref])
      expect(h.posts()).toMatchObject([...first, second])

      // The card of before the move.
      refuses('editMessageText')
      expect(await bridge.putItemCard(conversationId, closed, '-1001/5')).toBe('-1001/5')
      refuses('editMessageText')
      refuses('sendMessage')
      expect(await bridge.putItemCard(conversationId, card, '-1001/5')).toMatch(/^-100999\//)
      expect(edits()).toEqual([ref, ref, ...(isNoted ? [] : ['-1001/5', '-1001/5'])])
      expect(h.posts()).toMatchObject([...first, second, ...first, second])
      expect(h.stateStore.findThreadByReply(BOT_ID, -1001, 70)?.messageIds).toEqual([70])
    }
  )

  it('posts a reply whose wake lands at any point after a drain’s last read', async () => {
    const h = await harness()
    for (let hops = 0; hops < 12; hops += 1) {
      const m = memoryJournal([])
      let wake: Promise<void> | null = null
      const journal: ConnectorReplyJournal = {
        ...m.journal,
        readOwed: async (...args) => {
          const page = await m.journal.readOwed(...args)
          if (!wake) {
            // The reply fills just after this (empty) read; its wake comes `hops` steps later.
            m.rows.push(row(`d-${hops}`, `a-${hops}`, `Late answer ${hops}`))
            let later = Promise.resolve()
            for (let i = 0; i < hops; i += 1) {
              later = later.then(() => undefined)
            }
            wake = later.then(() => bridge.drainReplies(BOT_ID))
          }
          return page
        }
      }
      const bridge = new TelegramBridge({
        seam: () => null,
        host: () => ({}),
        stateStore: h.stateStore,
        getClient: () => h.client,
        listConnectedBotIds: () => [BOT_ID],
        getBotForTelegramId: () => bot,
        replyJournal: () => journal,
        now: () => NOW
      })
      await bridge.drainReplies(BOT_ID)
      await wake
      expect(m.sentIds).toEqual([`d-${hops}`])
    }
  })
})

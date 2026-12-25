// What a Telegram chat receives from the reply outbox: each answer once, to the right message and chat.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type {
  JournalConnectorReplyOutcome,
  JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type {
  ConnectorReplyCutJournal,
  ConnectorReplyJournal
} from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import { conversationReplyFill } from '../external-conversations/external-conversation-reply-fill'
import { ConnectorReplyRecovery } from '../external-conversations/external-conversation-reply-recovery'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import {
  cutJournalConnectorReplies,
  fillJournalConnectorReplies,
  holdJournalConnectorRepliesForRetry,
  recutJournalConnectorReplies,
  releaseJournalConnectorClaim,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { readJournalDomainDispatchItem } from '../native-chat/agent-session-journal/dispatch/journal-domain-dispatch-placement'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-schema'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { readJournalDomainItems } from '../native-chat/agent-session-journal/history/journal-sql-item-reads'
import { setConnectorClaimSource } from '../native-chat/agent-session-wire/recovery/structured-agent-session-connector-claims'
import { continuationEnvelopeOf } from '../native-chat/agent-session-wire/recovery/structured-agent-session-restart-continuation-envelope'
import Database from '../sqlite/sync-database'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { telegramReplyAccount } from './telegram-bridge-delivery'
import { createTelegramTurnUi, finishTelegramTurns } from './telegram-bridge-slots'
import { prepareInboundTelegramText } from './telegram-media'
import { TelegramRecentContext } from './telegram-recent-context'
import {
  drainTelegramOutboxForBot,
  TelegramAnswerProgress,
  type TelegramFinishedSlot
} from './telegram-reply-drain'
import { TelegramRouter } from './telegram-router'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '100001001'
const TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const NOW = 1_700_000_100_000
const DM = `telegram:${BOT_ID}:500001:dm`
const GROUP = `telegram:${BOT_ID}:-100500:chain:40`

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

const groupSlot = (id: number): TelegramFinishedSlot => ({
  startedAt: NOW,
  meta: { replyToMessageId: id }
})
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
      finishSlot?: (id: string, ids: readonly string[]) => Promise<TelegramFinishedSlot | undefined>
      onRetryAfter?: (delayMs: number) => void
    } = {}
  ) =>
    drainTelegramOutboxForBot({
      journal,
      telegramBotId: BOT_ID,
      client: h.client,
      stateStore: h.stateStore,
      getBot: () => bot,
      finishSlot: extra.finishSlot ?? (async () => undefined),
      progress: extra.progress ?? new TelegramAnswerProgress(),
      onRetryAfter: extra.onRetryAfter ?? (() => {}),
      now: () => NOW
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

  it('sends a reply owed to a group that became a supergroup to the new chat, and marks it sent', async () => {
    const h = await harness()
    h.fake.injectNextError(TOKEN, 'sendMessage', {
      status: 400,
      errorCode: 400,
      description: 'Bad Request: group chat was upgraded to a supergroup chat',
      migrateToChatId: -100777
    })
    const m = memoryJournal([row('d-1', 'a-1', 'Status is green', GROUP)])
    await drain(h, m.journal)
    expect(
      h.posts().map((p) => [p.chatId, p.text.startsWith('Status is green'), p.replyTo])
    ).toEqual([
      [-100500, true, 40],
      [-100777, true, undefined]
    ])
    expect(m.sentIds).toEqual(['d-1'])
  })

  it('after a failed send, retries to the same message without closing another message’s status', async () => {
    const h = await harness()
    const slots = [10, 11].map(groupSlot)
    const finishSlot = async () => slots.shift()
    const progress = new TelegramAnswerProgress()
    h.fake.injectNextError(TOKEN, 'sendMessage', {
      status: 502,
      errorCode: 502,
      description: 'Bad Gateway'
    })
    const m = memoryJournal([row('d-1', 'a-1', 'First answer', GROUP)])
    await drain(h, m.journal, { progress, finishSlot })
    expect(m.sentIds).toEqual([])
    await drain(h, m.journal, { progress, finishSlot })
    expect(h.posts().map((p) => p.replyTo)).toEqual([10, 10])
    expect(slots.map((s) => s.meta.replyToMessageId)).toEqual([11])
    expect(m.sentIds).toEqual(['d-1'])
  })

  it('never quotes in DMs (chunks, reply.md, status, follow-ups, notices, restarts) while keeping group quotes unchanged', async () => {
    const h = await harness()
    const dmTarget = { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' as const }
    const dmTopicId = `telegram:${BOT_ID}:500001:topic:7`
    const groupTarget = {
      telegramBotId: BOT_ID,
      chatId: -100500,
      kind: 'chain' as const,
      rootMessageId: 40
    }
    const slots = createTelegramTurnUi({ stateStore: h.stateStore, now: () => NOW })
    cleanups.push(() => slots.clearAccount())
    const finishSlot = (id: string, ids: readonly string[]) => finishTelegramTurns(slots, id, ids)
    const open = (t: typeof dmTarget | typeof groupTarget, extId: string, msgId: number) =>
      slots.open({
        accountId: BOT_ID,
        externalId: extId,
        deliveryId: `d-${msgId}`,
        meta: { client: h.client, target: t, replyToMessageId: msgId }
      })
    await open(dmTarget, DM, 10)
    await open(dmTarget, DM, 11)
    const para = (tag: string) => `${tag} ${'word '.repeat(700)}`.trim()
    const multiChunk = [para('one'), para('two')].join('\n\n')
    const longDoc = 'Long report line.\n\n'.repeat(700)
    const dmJournal = memoryJournal([
      row('d-10', 'a-dm-1', multiChunk, DM),
      row('d-11', 'a-dm-2', longDoc, DM),
      // Stored/restarted replies with no active slot (plain DM and private-chat topic).
      row('d-dm-3', 'a-dm-3', 'After restart', DM),
      row('d-dm-4', 'a-dm-4', 'Topic after restart', dmTopicId)
    ])
    await drain(h, dmJournal.journal, { finishSlot })

    // Media skip notice and unauthorized notice in a DM also omit reply_parameters.
    await prepareInboundTelegramText(
      h.client,
      {
        message_id: 12,
        date: Math.floor(NOW / 1000),
        chat: { id: 500001, type: 'private' },
        document: { file_id: 'big', file_unique_id: 'u', file_size: 25 * 1024 * 1024 }
      },
      dmTarget,
      ['check'],
      async () => true
    )
    const router = new TelegramRouter({
      stateStore: h.stateStore,
      recentContext: new TelegramRecentContext(),
      getBot: () => bot,
      now: () => NOW
    })
    const cred = {
      telegramBotId: BOT_ID,
      botToken: TOKEN,
      botUsername: 'scout_bot',
      botName: 'Scout',
      botId: bot.id,
      ownerUserId: '500001',
      updatedAt: '2026-12-09T00:00:00.000Z'
    }
    const dmUnauth = await router.routeUpdate(cred, {
      update_id: 1,
      message: {
        message_id: 13,
        date: Math.floor(NOW / 1000),
        chat: { id: 600002, type: 'private' },
        from: { id: 600002, is_bot: false, first_name: 'Stranger' },
        text: 'hi'
      }
    })
    expect(dmUnauth.kind).toBe('notice')
    if (dmUnauth.kind === 'notice') {
      await h.client.sendMessage(dmUnauth)
    }

    const dmCalls = h.fake.recordedCalls.filter(
      (c) => c.method === 'sendMessage' || c.method === 'sendDocument'
    )
    expect(dmCalls.length).toBeGreaterThanOrEqual(8)
    for (const call of dmCalls) {
      if (call.method === 'sendDocument') {
        expect(call.rawBody ?? '').not.toContain('reply_parameters')
      } else {
        expect(call.body.reply_parameters).toBeUndefined()
      }
    }
    const topicCall = dmCalls.find(
      (c) => c.method === 'sendMessage' && String(c.body.text ?? '').includes('Topic after restart')
    )
    expect(topicCall?.body.message_thread_id).toBe(7)

    // Group: status, first chunk only, reply.md, restarted chain fallback, and notices keep quotes.
    const beforeGroup = h.fake.recordedCalls.length
    await open(groupTarget, GROUP, 55)
    await open(groupTarget, GROUP, 56)
    const groupJournal = memoryJournal([
      row('d-55', 'a-g-1', multiChunk, GROUP),
      row('d-56', 'a-g-2', longDoc, GROUP),
      row('d-g-3', 'a-g-3', 'Restarted group chain reply', GROUP)
    ])
    await drain(h, groupJournal.journal, { finishSlot })
    await prepareInboundTelegramText(
      h.client,
      {
        message_id: 57,
        date: Math.floor(NOW / 1000),
        chat: { id: -100500, type: 'supergroup' },
        document: { file_id: 'big2', file_unique_id: 'u2', file_size: 25 * 1024 * 1024 }
      },
      groupTarget,
      ['check'],
      async () => true
    )
    const groupUnauth = await router.routeUpdate(cred, {
      update_id: 2,
      message: {
        message_id: 58,
        date: Math.floor(NOW / 1000),
        chat: { id: -100500, type: 'supergroup', title: 'Ops' },
        from: { id: 600002, is_bot: false, first_name: 'Stranger' },
        text: '@scout_bot hi'
      }
    })
    expect(groupUnauth.kind).toBe('notice')
    if (groupUnauth.kind === 'notice') {
      await h.client.sendMessage(groupUnauth)
    }

    const groupCalls = h.fake.recordedCalls
      .slice(beforeGroup)
      .filter((c) => c.method === 'sendMessage' || c.method === 'sendDocument')
    const groupSummary = groupCalls.map((c) =>
      c.method === 'sendDocument'
        ? { method: c.method, hasReply56: (c.rawBody ?? '').includes('"message_id":56') }
        : {
            method: c.method,
            text: String(c.body.text ?? '').slice(0, 14),
            replyTo: replyTarget(c.body.reply_parameters)
          }
    )
    expect(groupSummary).toEqual([
      { method: 'sendMessage', text: 'Working on it…', replyTo: 55 },
      { method: 'sendMessage', text: 'Working on it…', replyTo: 56 },
      { method: 'sendMessage', text: 'one word word ', replyTo: 55 },
      { method: 'sendMessage', text: 'two word word ', replyTo: undefined },
      { method: 'sendDocument', hasReply56: true },
      { method: 'sendMessage', text: 'Restarted grou', replyTo: 40 },
      { method: 'sendMessage', text: 'Skipped file-5', replyTo: 57 },
      { method: 'sendMessage', text: 'Only the owner', replyTo: 58 }
    ])
  })

  it('resumes a long answer at the first chunk Telegram did not take', async () => {
    const h = await harness()
    const para = (tag: string) => `${tag} ${'word '.repeat(700)}`.trim()
    const prose = [para('alpha'), para('bravo'), para('charlie')].join('\n\n')
    const progress = new TelegramAnswerProgress()
    const m = memoryJournal([row('d-1', 'a-1', prose)])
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
    expect(h.posts().every((p) => p.replyTo === undefined)).toBe(true)
    expect(m.sentIds).toEqual(['d-1'])
  })

  const longParas = ['alpha', 'bravo', 'charlie', 'delta'].map((t) => `${t}${' word'.repeat(700)}`)
  const longProse = longParas.join('\n\n')
  const longChunks = [...longParas.slice(0, 3), `${longParas[3]!}\n\n<i>Scout · 1s</i>`]
  const tdlibNoDocs = 'Bad Request: not enough rights to send documents to the chat'
  const rejectDoc = (h: Awaited<ReturnType<typeof harness>>, status: number, description: string) =>
    h.fake.injectNextError(TOKEN, 'sendDocument', { status, errorCode: status, description })
  const expectFallback = (h: Awaited<ReturnType<typeof harness>>, sentIds: string[]) => {
    const msgs = h
      .calls('sendMessage')
      .map((c) => [c.body.text, replyTarget(c.body.reply_parameters)])
    expect([h.calls('sendDocument').length, sentIds]).toEqual([1, ['d-1']])
    expect(msgs).toEqual(longChunks.map((text, i) => [text, i === 0 ? 55 : undefined]))
  }

  it.each([
    [400, tdlibNoDocs],
    [400, 'Bad Request: CHAT_SEND_DOCS_FORBIDDEN'],
    [403, 'Forbidden: CHAT_SEND_MEDIA_FORBIDDEN']
  ])('falls back to text chunks when reply.md is refused (%i %s)', async (status, description) => {
    const h = await harness()
    rejectDoc(h, status, description)
    const m = memoryJournal([row('d-1', 'a-1', longProse, GROUP)])
    expect(await drain(h, m.journal, { finishSlot: async () => groupSlot(55) })).toBe(true)
    expectFallback(h, m.sentIds)
  })

  it('resumes chunked text fallback after a mid-stream failure without retrying reply.md', async () => {
    const h = await harness()
    rejectDoc(h, 400, tdlibNoDocs)
    let attempts = 0
    const origSend = h.client.sendMessageWithHtmlFallback.bind(h.client)
    h.client.sendMessageWithHtmlFallback = async (p) =>
      ++attempts === 3 ? Promise.reject(new Error('socket hang up')) : origSend(p)
    const slots = [groupSlot(55)]
    const opts = { progress: new TelegramAnswerProgress(), finishSlot: async () => slots.shift() }
    const m = memoryJournal([row('d-1', 'a-1', longProse, GROUP)])
    await drain(h, m.journal, opts)
    expect(m.sentIds).toEqual([])
    await drain(h, m.journal, opts)
    expectFallback(h, m.sentIds)
  })

  it('keeps non-rights 400 permanent and leaves file-allowing groups on reply.md', async () => {
    const h = await harness()
    const retries: number[] = []
    rejectDoc(h, 400, 'Bad Request: chat not found')
    const m = memoryJournal(['1', '2'].map((n) => row(`d-${n}`, `a-${n}`, longProse, GROUP)))
    const onRetryAfter = (ms: number) => retries.push(ms)
    await drain(h, m.journal, { finishSlot: async () => groupSlot(55), onRetryAfter })
    const docs = h.calls('sendDocument')
    const raw = docs[1]!.rawBody?.toString('utf8') ?? ''
    expect([docs.length, h.calls('sendMessage').length, retries.length]).toEqual([2, 0, 0])
    expect(raw).toMatch(/alpha word[\s\S]*<i>Scout · 1s<\/i>/)
    expect(raw).toContain('filename="reply.md"')
    expect(raw).toContain('"message_id":55')
    expect(m.sentIds).toEqual(['d-1', 'd-2'])
  })

  it('posts nothing for a deliberate silence, and marks it sent', async () => {
    const h = await harness()
    const m = memoryJournal([row('d-1', 'a-1', '', DM, 'quiet')])
    await drain(h, m.journal)
    expect(h.posts()).toEqual([])
    expect(m.sentIds).toEqual(['d-1'])
  })

  it('warns that actions may have run when a no_answer turn ran tools', async () => {
    const h = await harness()
    const m = memoryJournal([
      row('d-1', 'a-1', '', DM, 'no_answer', true),
      row('d-2', 'a-2', '', DM, 'no_answer')
    ])
    await drain(h, m.journal)
    expect(h.posts().map((p) => p.text)).toEqual([
      '<i>No reply was written. Ask again if you still need one. Some actions may have run; check before asking again.</i>',
      '<i>No reply was written. Ask again if you still need one.</i>'
    ])
    expect(m.sentIds).toEqual(['d-1', 'd-2'])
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

  it('takes the buttons off a Telegram prompt that was answered in Orca', async () => {
    const h = await harness()
    let emit!: (e: ConversationEvent | ConversationSnapshot) => void
    const seam: Pick<ExternalConversationSeam, 'watch'> = {
      watch: (_host, listener) => {
        emit = listener
        return () => {}
      }
    }
    const bridge = new TelegramBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge only watches here
      seam: () => seam as ExternalConversationSeam,
      host: () => ({}),
      stateStore: h.stateStore,
      getClient: () => h.client,
      listConnectedBotIds: () => [BOT_ID],
      getBotForTelegramId: () => bot,
      now: () => NOW
    })
    bridge.startWatching()
    const pane = {
      conversation: { source: 'telegram' as const, externalId: DM },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1'
    }
    const prompt = {
      kind: 'approval' as const,
      promptId: 'p-1',
      tool: 'Bash',
      summary: 'Run the deploy script',
      options: [
        { id: 'allow', label: 'Allow' },
        { id: 'deny', label: 'Deny' }
      ],
      raisedBy: 'conversation' as const
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test prompt in the contract's shape
    emit({ ...pane, kind: 'prompt', prompt } as ConversationEvent)
    await expect.poll(() => h.fake.recordedCalls.some((c) => c.method === 'sendMessage')).toBe(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test prompt in the contract's shape
    emit({
      ...pane,
      kind: 'prompt',
      prompt,
      answered: true,
      answeredWith: 'Allow'
    } as ConversationEvent)
    await expect
      .poll(() => h.fake.recordedCalls.find((c) => c.method === 'editMessageText')?.body)
      .toMatchObject({ text: expect.stringContaining('✓ Allow in Orca') })
    const edit = h.fake.recordedCalls.find((c) => c.method === 'editMessageText')!
    expect(edit.body.reply_markup).toBeUndefined()
    bridge.stopWatching()
  })

  it('delivers the auto-resumed reply once after a Claude-aliased mid-turn restart', async () => {
    const h = await harness()
    const dbDir = mkdtempSync(join(tmpdir(), 'telegram-restart-alias-'))
    const target = { sessionId: 'tg-chat-1', epoch: 'e' }
    const facts = {
      identity: {
        sessionId: 'tg-chat-1',
        workspaceId: 'ws-scout',
        hostId: 'local',
        agent: 'claude' as const,
        providerHandle: null
      }
    }
    const openDb = () => {
      const db = new Database(join(dbDir, 'journal.db'))
      migrateJournalDomainSchema(db)
      ensureAgentSessionAttachmentClaimTables(db)
      db.prepare(
        `INSERT OR IGNORE INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
         VALUES('ws-scout','tg-chat-1','e',10,1)`
      ).run()
      const admit = (messageId: string, body: AgentJournalMessageItem) => {
        db.exec('BEGIN IMMEDIATE')
        try {
          applyJournalDomainSubmission(
            db,
            dbDir,
            target,
            {
              kind: 'submission',
              input: {
                clientMessageId: messageId,
                body,
                payloadFingerprint: agentSessionSendBodyFingerprint('tg-chat-1', body),
                fence: 1,
                handoverRecorded: true,
                origin: 'client',
                source: { kind: 'user' }
              }
            },
            facts,
            NOW
          )
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      }
      const recordAlias = (providerItemId: string, messageId: string) => {
        db.prepare(
          `INSERT OR REPLACE INTO journal_item_aliases(session_id,epoch,provider_item_id,item_id,echo_declared)
           VALUES(?,?,?,?,0)`
        ).run('tg-chat-1', 'e', providerItemId, agentJournalSubmissionKey(messageId))
      }
      const journal: ConnectorReplyCutJournal = {
        read: async (sessionId) =>
          readJournalConnectorReplies(db).filter(
            (r) => sessionId === undefined || r.sessionId === sessionId
          ),
        readOwed: async (account, after, limit) =>
          readOwedJournalConnectorReplies(db, account, after, limit),
        fillOutcomes: async (fills) => fillJournalConnectorReplies(db, fills, NOW) > 0,
        sent: async (keys) => sentJournalConnectorReplies(db, keys, NOW),
        cut: async (rows) => cutJournalConnectorReplies(db, rows) > 0,
        recut: async (claim, cut, failure) =>
          recutJournalConnectorReplies(db, claim, cut, failure) > 0,
        releaseClaim: async (claim) => releaseJournalConnectorClaim(db, claim) > 0,
        holdForRetry: async (rows) => holdJournalConnectorRepliesForRetry(db, rows) > 0
      }
      return { db, admit, recordAlias, journal }
    }

    const cutAlias = 'claude:sess-tg:turn-cut'
    const resumeAlias = 'claude:sess-tg:turn-resumed'
    const deliveryId = `tg:${BOT_ID}:500001:9001`
    const run1 = openDb()
    run1.admit('m-tg-1', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Summarize release notes.' }],
      origin: 'connector',
      connectorConversation: { source: 'telegram', externalId: DM },
      connectorDelivery: {
        account: telegramReplyAccount(BOT_ID),
        conversation: { source: 'telegram', externalId: DM },
        deliveryId
      }
    })
    run1.recordAlias(cutAlias, 'm-tg-1')
    run1.db.close()

    const run2 = openDb()
    cleanups.push(
      () => setConnectorClaimSource(null),
      () => {
        try {
          run2.db.close()
        } catch {}
      },
      () => rmSync(dbDir, { recursive: true, force: true })
    )
    const msgOf = (id: string) =>
      readJournalDomainDispatchItem(run2.db, target, agentJournalSubmissionKey(id))!.item
    const items: AgentJournalRenderItem[] = [
      msgOf('m-tg-1'),
      {
        itemId: 'legacy:claude:tg-cut',
        revision: 2,
        sequence: 20,
        observedAt: NOW + 1_000,
        body: {
          kind: 'turn',
          turnId: 'tg-cut',
          state: 'interrupted',
          startedAt: NOW + 500,
          userItemId: cutAlias
        }
      }
    ]
    const chat = {
      conversation: async () => ({}),
      journalReads: async () => ({
        operationWindow: async () => ({
          snapshot: {
            sessionId: 'tg-chat-1',
            cursor: { epoch: 'e', sequence: 99 },
            items,
            submissions: []
          },
          complete: true
        }),
        canonicalItemIds: async (itemIds: readonly string[]) => {
          const res = readJournalDomainItems(run2.db, target, {
            kind: 'canonical-item-ids',
            itemIds
          })
          return res.kind === 'canonical-item-ids' ? res.items : []
        }
      }),
      observeJournalPublications: () => () => {}
    }

    const bridge = new TelegramBridge({
      seam: () => null,
      host: () => ({}),
      stateStore: h.stateStore,
      getClient: () => h.client,
      listConnectedBotIds: () => [BOT_ID],
      getBotForTelegramId: () => bot,
      replyJournal: () => run2.journal,
      now: () => NOW + 5_000
    })
    const filled = () => void bridge.drainReplies(BOT_ID)
    const launchSettled = Promise.withResolvers<void>()
    const recovery = new ConnectorReplyRecovery({
      journal: () => run2.journal,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat implements only ReplyRecoveryChat
      chat: () => chat as never,
      hasSession: () => true,
      isBot: () => true,
      agentOf: () => 'claude',
      fillTurn: conversationReplyFill(() => run2.journal, filled),
      filled,
      continuationsSettled: launchSettled.promise
    })
    setConnectorClaimSource((sessionId, cut) => recovery.claimFor(sessionId, cut))

    const { body: contBody } = await continuationEnvelopeOf(
      'tg-chat-1',
      2,
      { work: { id: 'tg-cut' } },
      'c-tg-1'
    )
    expect(contBody.connectorClaim?.origin.map((s) => s.deliveryId)).toEqual([deliveryId])
    run2.admit('c-tg-1', contBody)
    run2.recordAlias(resumeAlias, 'c-tg-1')
    launchSettled.resolve()

    items.push(
      msgOf('c-tg-1'),
      {
        itemId: 'said-tg-resumed',
        revision: 1,
        sequence: 30,
        observedAt: NOW + 6_000,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Release notes summary ready.' }]
        },
        turnScope: { kind: 'turn', turnItemId: 'legacy:claude:tg-resumed' }
      },
      {
        itemId: 'legacy:claude:tg-resumed',
        revision: 2,
        sequence: 31,
        observedAt: NOW + 6_500,
        body: {
          kind: 'turn',
          turnId: 'tg-resumed',
          state: 'completed',
          outcome: 'success',
          startedAt: NOW + 5_500,
          completedAt: NOW + 6_500,
          userItemId: resumeAlias
        }
      }
    )
    await recovery.boot()
    await expect
      .poll(() => h.posts().some((p) => p.text.includes('Release notes summary ready.')))
      .toBe(true)
    expect(h.posts()).toHaveLength(1)
    expect(h.posts()[0]!.text).not.toContain('stopped before it answered')
    recovery.dispose()
    bridge.stopWatching()
  })
})

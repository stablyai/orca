// What a Telegram chat receives from the reply outbox: each answer once, to the right message and chat.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  JournalConnectorReplyOutcome,
  JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge, telegramReplyAccount } from './telegram-bridge'
import type { TurnSlot } from './telegram-bridge-slots'
import { drainTelegramOutboxForBot, TelegramAnswerProgress } from './telegram-reply-drain'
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
  outcome: JournalConnectorReplyOutcome = 'answered'
): JournalConnectorReplyRow {
  return {
    account: telegramReplyAccount(BOT_ID),
    deliveryId,
    conversation: { source: 'telegram', externalId },
    sessionId: 's-1',
    epoch: 'e-1',
    messageId: `m-${deliveryId}`,
    queued: false,
    fill: { answerDeliveryId, outcome, prose, filledAt: NOW }
  }
}

function replyTarget(params: unknown): number | undefined {
  return typeof params === 'object' &&
    params !== null &&
    'message_id' in params &&
    typeof params.message_id === 'number'
    ? params.message_id
    : undefined
}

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
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup()
    }
  })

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
    return { fake, client, stateStore, posts }
  }

  function drain(
    h: Awaited<ReturnType<typeof harness>>,
    journal: ConnectorReplyJournal,
    extra: {
      progress?: TelegramAnswerProgress
      finishSlot?: (id: string, count: number) => Promise<TurnSlot | undefined>
    } = {}
  ) {
    return drainTelegramOutboxForBot({
      journal,
      telegramBotId: BOT_ID,
      client: h.client,
      stateStore: h.stateStore,
      getBot: () => bot,
      finishSlot: extra.finishSlot ?? (async () => undefined),
      progress: extra.progress ?? new TelegramAnswerProgress(),
      onRetryAfter: () => {},
      now: () => NOW
    })
  }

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
    const slots: TurnSlot[] = [10, 11].map((replyToMessageId) => ({
      shortTurnId: `t${replyToMessageId}`,
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      replyToMessageId,
      lastEditedAt: NOW,
      startedAt: NOW,
      active: true
    }))
    const finishSlot = async () => slots.shift()
    const progress = new TelegramAnswerProgress()
    h.fake.injectNextError(TOKEN, 'sendMessage', {
      status: 502,
      errorCode: 502,
      description: 'Bad Gateway'
    })
    const m = memoryJournal([row('d-1', 'a-1', 'First answer')])
    await drain(h, m.journal, { progress, finishSlot })
    expect(m.sentIds).toEqual([])
    await drain(h, m.journal, { progress, finishSlot })
    expect(h.posts().map((p) => p.replyTo)).toEqual([10, 10])
    expect(slots.map((s) => s.replyToMessageId)).toEqual([11])
    expect(m.sentIds).toEqual(['d-1'])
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
    expect(m.sentIds).toEqual(['d-1'])
  })

  it('posts nothing for a deliberate silence, and marks it sent', async () => {
    const h = await harness()
    const m = memoryJournal([row('d-1', 'a-1', '', DM, 'quiet')])
    await drain(h, m.journal)
    expect(h.posts()).toEqual([])
    expect(m.sentIds).toEqual(['d-1'])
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
})

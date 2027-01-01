import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { connectorPostAttempts } from '../external-conversations/connector-post-attempts'
import { conversationReplyFill } from '../external-conversations/external-conversation-reply-fill'
import { queueLocalReply } from '../external-conversations/local-connector-replies'
import {
  enqueueFilledJournalConnectorReply,
  fillJournalConnectorReplies,
  recordJournalConnectorReplies,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-schema'
import Database from '../sqlite/sync-database'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { telegramReplyAccount } from './telegram-bridge-delivery'
import { drainTelegramOutboxForBot, TelegramAnswerProgress } from './telegram-reply-drain'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '100001002'
const TOKEN = `${BOT_ID}:TEST_ONLY_silence_${'a'.repeat(20)}`
const NOW = 1_700_000_100_000
const KEY = { source: 'telegram', externalId: `telegram:${BOT_ID}:500001:dm` }

// The outbox posts in the order things were said, so replies need the turn ends' clock.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: NOW }))

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  vi.useRealTimers()
})

const REQUEST = `tg:${BOT_ID}:500001:7`
const INTERIM = { paneKey: 'chat:silence', key: KEY, turnId: 1, provenRequest: REQUEST }
const REFUSED = {
  status: 403,
  errorCode: 403,
  description: 'Forbidden: bot was blocked by the user'
}
const SERVER_ERROR = { status: 500, errorCode: 500, description: 'Internal Server Error' }

const requestOf = (message: number) => `tg:${BOT_ID}:500001:${message}`
const stampOf = (message: number, conversation: typeof KEY) => ({
  account: telegramReplyAccount(BOT_ID),
  deliveryId: requestOf(message),
  conversation
})

async function telegramChat() {
  const dir = mkdtempSync(join(tmpdir(), 'tg-silence-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const fake = new FakeTelegramServer()
  await fake.start()
  cleanups.push(() => fake.close())
  fake.registerBot(TOKEN, { id: Number(BOT_ID), is_bot: true, first_name: 'Scout' })
  // Orca's memory of posts it tried ends with each run, so every reply id is new to the next one.
  let replies = 0

  /** One run of Orca: opens its saved files, does `work`, drains, and quits. */
  const run = async (
    work: (chat: {
      journal: ConnectorReplyJournal
      stateStore: TelegramStateStore
      interim: (
        text: string,
        more?: Partial<Parameters<typeof queueLocalReply>[1]>
      ) => Promise<void>
      end: (
        outcome: 'answered' | 'quiet' | 'no_answer' | 'unattributed',
        prose?: string,
        request?: string
      ) => Promise<void>
      /** A person's message, admitted and not yet answered. */
      asks: (message: number, conversation?: typeof KEY) => void
      /** The bot's turn for that message ends with `prose`, closing its request as Orca does. */
      turnEnds: (message: number, prose?: string, conversation?: typeof KEY) => Promise<unknown>
      drain: () => Promise<boolean>
    }) => Promise<unknown>
  ) => {
    const db = new Database(join(dir, 'journal.db'))
    try {
      migrateJournalDomainSchema(db)
      const journal: ConnectorReplyJournal = {
        read: async (...query) => readJournalConnectorReplies(db, ...query),
        readOwed: async (...page) => readOwedJournalConnectorReplies(db, ...page),
        fillOutcomes: async (fills) => fillJournalConnectorReplies(db, fills, NOW) > 0,
        enqueueFilled: async (row) => enqueueFilledJournalConnectorReply(db, row),
        sent: async (keys) => sentJournalConnectorReplies(db, keys, NOW)
      }
      const stateStore = new TelegramStateStore(join(dir, 'state.json'))
      const progress = new TelegramAnswerProgress()
      const drain = () =>
        drainTelegramOutboxForBot({
          journal,
          telegramBotId: BOT_ID,
          client: new TelegramBotApiClient({ token: TOKEN, apiBaseUrl: fake.baseUrl }),
          stateStore,
          getBot: () => null,
          finishSlot: async () => undefined,
          progress,
          now: () => NOW
        })
      await work({
        journal,
        stateStore,
        drain,
        asks: (message, conversation = KEY) =>
          recordJournalConnectorReplies(
            db,
            { sessionId: 'silence', epoch: 'e' },
            `m-${message}`,
            true,
            {
              kind: 'message',
              role: 'user',
              blocks: [],
              connectorDelivery: stampOf(message, conversation)
            }
          ),
        turnEnds: (message, prose = '', conversation = KEY) =>
          conversationReplyFill(
            () => journal,
            () => undefined
          )({
            sessionId: 'silence',
            turnItemId: `turn-${message}`,
            stamps: [stampOf(message, conversation)],
            outcome: 'success',
            prose,
            bot: true,
            links: []
          }),
        interim: (text, more) =>
          queueLocalReply(journal, {
            ...INTERIM,
            replyId: `r-${(replies += 1)}-${dir}`,
            text,
            ...more
          }),
        end: async (outcome, prose = '', request = REQUEST) => {
          await journal.enqueueFilled?.({
            account: telegramReplyAccount(BOT_ID),
            deliveryId: request,
            conversation: KEY,
            sessionId: 'silence',
            prose,
            filledAt: NOW
          })
          db.prepare(
            'UPDATE journal_connector_replies SET outcome=?, answer_delivery_id=delivery_id, prose=?, filled_at=? WHERE delivery_id=?'
          ).run(outcome, prose, NOW, request)
        }
      })
      await drain()
      await stateStore.flush()
    } finally {
      db.close()
    }
  }
  const posts = () =>
    fake.recordedCalls
      .filter((call) => call.method === 'sendMessage')
      .map((call) => [
        call.body.text,
        call.body.disable_notification === true ? 'silent' : 'rings',
        ...(call.body.reply_parameters ? [call.body.reply_parameters] : [])
      ])
  return { fake, run, posts }
}

const NOTICE = "<i>I've replied above.</i>"
const quoting = (messageId: unknown) => ({
  message_id: messageId,
  allow_sending_without_reply: true
})

it('keeps an interim reply silent, and the final answer audible, across a failed send and a restart', async () => {
  const { fake, run, posts } = await telegramChat()
  const replyId = 'same-reply'
  fake.injectNextError(TOKEN, 'sendMessage', SERVER_ERROR)
  await run(({ asks, interim }) => {
    asks(7)
    return interim('Halfway there', { replyId })
  })
  // That note lives in memory only, so a restarted Orca has none.
  connectorPostAttempts.attempted(INTERIM.paneKey, replyId)()
  await run(async ({ interim, end }) => {
    // The agent's own retry, after its turn could no longer be proven.
    await interim('Halfway there', { replyId, provenRequest: undefined })
    await end('answered', 'All done')
  })
  expect(posts()).toEqual([
    ['Halfway there', 'silent'],
    ['Halfway there', 'silent'],
    ['All done', 'rings']
  ])
})

it('rings once, quoting the last silent post, when a turn ends with no words', async () => {
  const { run, posts } = await telegramChat()
  await run(async ({ asks, interim, drain }) => {
    asks(7)
    await interim('Looking')
    await drain()
    await interim('Here is the answer')
  })
  await run(async ({ journal, end, drain }) => {
    // A crash after Telegram took the notice, before the journal heard.
    journal.sent = async () => {
      throw new Error('crashed')
    }
    await end('quiet')
    await drain()
    expect(await journal.readOwed(telegramReplyAccount(BOT_ID), null, 50)).toHaveLength(1)
  })
  await run(async () => {})
  expect(posts()).toEqual([
    ['Looking', 'silent'],
    ['Here is the answer', 'silent'],
    // The fake server numbers a chat's messages from 1000.
    [NOTICE, 'rings', quoting(1001)]
  ])
})

it('holds the notice until the silent post is sent, and drops it when that post is refused', async () => {
  const waited = await telegramChat()
  waited.fake.injectNextError(TOKEN, 'sendMessage', SERVER_ERROR)
  await waited.run(async ({ asks, interim, end }) => {
    asks(7)
    await interim('Here is the answer')
    await end('quiet')
  })
  expect(waited.posts()).toEqual([['Here is the answer', 'silent']])
  await waited.run(async () => {})
  expect(waited.posts().slice(1)).toEqual([
    ['Here is the answer', 'silent'],
    [NOTICE, 'rings', quoting(expect.any(Number))]
  ])

  const refused = await telegramChat()
  refused.fake.injectNextError(TOKEN, 'sendMessage', REFUSED)
  await refused.run(async ({ asks, interim, end }) => {
    asks(7)
    await interim('Here is the answer')
    await end('quiet')
  })
  await refused.run(async () => {})
  expect(refused.posts()).toEqual([['Here is the answer', 'silent']])
})

it('points at a long silent post whose last part Telegram refused', async () => {
  const { fake, run, posts } = await telegramChat()
  await run(async ({ asks, interim, end, stateStore }) => {
    asks(7)
    const save = stateStore.saveAnswerProgress.bind(stateStore)
    let refused = false
    stateStore.saveAnswerProgress = async (...progress) => {
      if (!refused) {
        refused = true
        fake.injectNextError(TOKEN, 'sendMessage', REFUSED)
      }
      return save(...progress)
    }
    await interim(`${'A'.repeat(3_500)}\n\n${'B'.repeat(3_500)}`)
    await end('quiet')
  })
  expect(posts()).toEqual([
    [expect.stringContaining('AAA'), 'silent'],
    [expect.stringContaining('BBB'), 'silent'],
    [NOTICE, 'rings', quoting(1000)]
  ])
})

it('points at the silent answer when the turn ends empty, and says there was none only without one', async () => {
  const { fake, run, posts } = await telegramChat()
  fake.injectNextError(TOKEN, 'sendMessage', SERVER_ERROR)
  await run(async ({ asks, interim, end }) => {
    asks(7)
    await interim('Here is the answer')
    await end('no_answer')
  })
  expect(posts()).toEqual([['Here is the answer', 'silent']])
  await run(({ end }) => end('no_answer', '', `tg:${BOT_ID}:500001:8`))
  expect(posts().slice(1)).toEqual([
    ['Here is the answer', 'silent'],
    [NOTICE, 'rings', quoting(expect.any(Number))],
    [expect.stringContaining('No reply was written'), 'rings']
  ])
})

it('stays quiet for a turn whose silent posts belong to another request, were followed by a ring, or whose answer is still to come', async () => {
  const { run, posts } = await telegramChat()
  await run(async ({ asks, interim, end, drain }) => {
    asks(7)
    await end('quiet', '', `tg:${BOT_ID}:500001:5`)
    await interim('For request 7')
    await end('quiet', '', `tg:${BOT_ID}:500001:6`)
    await drain()
    await interim('A post that rings', { provenRequest: undefined })
    await drain()
    await end('quiet')
    const taken = `tg:${BOT_ID}:500001:8`
    asks(8)
    await interim('Still checking', { provenRequest: taken })
    await drain()
    asks(9)
    await end('unattributed', '', taken)
  })
  expect(posts()).toEqual([
    ['For request 7', 'silent'],
    ['A post that rings', 'rings'],
    ['Still checking', 'silent']
  ])
})

it('hands a silent answer on when "thanks" takes over its turn, and rings once when no turn says more', async () => {
  const { run, posts } = await telegramChat()
  await run(async ({ asks, interim, turnEnds, drain }) => {
    asks(9)
    await interim('Here is the answer', { provenRequest: requestOf(9) })
    await drain()
    asks(10)
    await turnEnds(9)
  })
  expect(posts()).toEqual([['Here is the answer', 'silent']])
  await run(({ turnEnds }) => turnEnds(10, 'NO_REPLY'))
  await run(async ({ asks, turnEnds }) => {
    asks(11)
    await turnEnds(11, 'NO_REPLY')
  })
  expect(posts().slice(1)).toEqual([[NOTICE, 'rings', quoting(expect.any(Number))]])
})

it('carries it through several takeovers until a reply rings', async () => {
  const { run, posts } = await telegramChat()
  await run(async ({ asks, interim, turnEnds, drain }) => {
    asks(9)
    await interim('Here is the answer', { provenRequest: requestOf(9) })
    await drain()
    for (const message of [9, 10, 11]) {
      asks(message + 1)
      await turnEnds(message)
      await drain()
    }
    await turnEnds(12, 'You are welcome')
    await drain()
    asks(13)
    await turnEnds(13, 'NO_REPLY')
  })
  expect(posts()).toEqual([
    ['Here is the answer', 'silent'],
    ['You are welcome', 'rings']
  ])
})

it('rings at once when only another conversation has a request open, and never there', async () => {
  const { run, posts } = await telegramChat()
  const topic = { source: 'telegram', externalId: `telegram:${BOT_ID}:-1009:topic:3` }
  await run(async ({ asks, interim, end, turnEnds, drain }) => {
    asks(20, topic)
    asks(9)
    await interim('Here is the answer', { provenRequest: requestOf(9) })
    await end('unattributed', '', requestOf(9))
    await drain()
    await turnEnds(20, 'NO_REPLY', topic)
  })
  expect(posts()).toEqual([
    ['Here is the answer', 'silent'],
    [NOTICE, 'rings', quoting(expect.any(Number))]
  ])
})

it('waits to hand on a silent answer that is still being retried', async () => {
  const { fake, run, posts } = await telegramChat()
  await run(async ({ asks, interim, turnEnds }) => {
    asks(9)
    fake.injectNextError(TOKEN, 'sendMessage', SERVER_ERROR)
    await interim('Here is the answer', { provenRequest: requestOf(9) })
    asks(10)
    await turnEnds(9)
    await turnEnds(10, 'NO_REPLY')
  })
  await run(async () => {})
  expect(posts()).toEqual([
    ['Here is the answer', 'silent'],
    ['Here is the answer', 'silent'],
    [NOTICE, 'rings', quoting(expect.any(Number))]
  ])
})

it('still rings for a silent answer posted below a card whose send settles later', async () => {
  const { run, posts } = await telegramChat()
  await run(async ({ asks, interim, end, stateStore, drain }) => {
    asks(7)
    await interim('Here is the answer')
    await drain()
    const cardAbove = 1
    await stateStore.clearSilentPosts(BOT_ID, KEY.externalId, cardAbove)
    await end('quiet')
  })
  expect(posts().slice(1)).toEqual([[NOTICE, 'rings', quoting(expect.any(Number))]])
})

it('says the next question got no reply rather than pointing at the answer before it', async () => {
  const { run, posts } = await telegramChat()
  await run(async ({ asks, interim, turnEnds, drain }) => {
    asks(9)
    await interim('Here is the answer', { provenRequest: requestOf(9) })
    await drain()
    asks(10)
    await turnEnds(9)
    await drain()
    await turnEnds(10)
    await drain()
    asks(11)
    await turnEnds(11, 'NO_REPLY')
  })
  expect(posts()).toEqual([
    ['Here is the answer', 'silent'],
    [expect.stringContaining('No reply was written'), 'rings']
  ])
})

it('quotes the newest silent post when several taken-over turns settle together', async () => {
  const { run, posts } = await telegramChat()
  let newest: number | undefined
  await run(async ({ asks, interim, turnEnds, drain, stateStore }) => {
    for (const message of [9, 10]) {
      asks(message)
      await interim(`Answer ${message}`, { provenRequest: requestOf(message) })
      await drain()
    }
    newest = stateStore.getAnswerProgress(
      BOT_ID,
      `${KEY.externalId}\0${requestOf(10)}`
    )?.silentMessageId
    asks(11)
    await turnEnds(9)
    await turnEnds(10)
    await drain()
    await turnEnds(11, 'NO_REPLY')
  })
  expect(newest).toEqual(expect.any(Number))
  expect(posts().slice(2)).toEqual([[NOTICE, 'rings', quoting(newest)]])
})

it('rings at once when the other request is already settled, or the hand-on cannot be saved', async () => {
  const settled = await telegramChat()
  await settled.run(async ({ asks, interim, turnEnds, drain, journal }) => {
    asks(9)
    await interim('Here is the answer', { provenRequest: requestOf(9) })
    await drain()
    asks(10)
    const sent = journal.sent
    journal.sent = async () => {
      throw new Error('locked')
    }
    await turnEnds(10, 'NO_REPLY')
    await drain()
    journal.sent = sent
    await turnEnds(9)
  })
  expect(settled.posts().slice(1)).toEqual([[NOTICE, 'rings', quoting(expect.any(Number))]])

  const unsaved = await telegramChat()
  await unsaved.run(async ({ asks, interim, turnEnds, drain, stateStore }) => {
    asks(9)
    await interim('Here is the answer', { provenRequest: requestOf(9) })
    await drain()
    asks(10)
    const flush = stateStore.flush.bind(stateStore)
    stateStore.flush = async () => {
      throw new Error('disk full')
    }
    await turnEnds(9)
    await drain()
    stateStore.flush = flush
  })
  expect(unsaved.posts().slice(1)).toEqual([[NOTICE, 'rings', quoting(expect.any(Number))]])
})

it('rings for a post stored after its request was settled, since no turn end can point at it', async () => {
  const { run, posts } = await telegramChat()
  await run(async ({ asks, interim, turnEnds, drain }) => {
    asks(9)
    await turnEnds(9, 'NO_REPLY')
    await drain()
    await interim('Here is the answer', { provenRequest: requestOf(9) })
  })
  expect(posts()).toEqual([['Here is the answer', 'rings']])
})

it('rings when the request a post was silent for is on a later page than its answer, even if finding it fails once', async () => {
  const { run, posts } = await telegramChat()
  await run(async ({ asks, interim, drain, journal }) => {
    const requests = Array.from({ length: 51 }, (_, index) => 100 + index)
    requests.forEach((message) => asks(message))
    await interim('Here is the answer', { provenRequest: requestOf(150) })
    await drain()
    await journal.fillOutcomes(
      requests.map((message) => ({
        account: telegramReplyAccount(BOT_ID),
        deliveryId: requestOf(message),
        outcome: 'unattributed' as const,
        answerDeliveryId: requestOf(100),
        turnItemId: 'turn-100'
      }))
    )
    const read = journal.read.bind(journal)
    journal.read = async () => {
      journal.read = read
      throw new Error('locked')
    }
    await drain()
    await drain()
    expect(posts().slice(1)).toEqual([[NOTICE, 'rings', quoting(1000)]])
  })
  expect(posts()).toHaveLength(2)
})

it('hands nothing on when a card rings while the next request is looked up', async () => {
  const { run, posts } = await telegramChat()
  await run(async ({ asks, interim, turnEnds, drain, journal, stateStore }) => {
    asks(9)
    await interim('Here is the answer', { provenRequest: requestOf(9) })
    await drain()
    asks(10)
    await turnEnds(9)
    const read = journal.read.bind(journal)
    const cardBelow = 1001
    journal.read = async (...query) => {
      const rows = await read(...query)
      await stateStore.clearSilentPosts(BOT_ID, KEY.externalId, cardBelow)
      return rows
    }
    await drain()
    journal.read = read
    await turnEnds(10, 'NO_REPLY')
  })
  expect(posts()).toEqual([['Here is the answer', 'silent']])
})

it('hands nothing on when a ring is being recorded as the hand-on is written', async () => {
  const { run, posts } = await telegramChat()
  await run(async ({ asks, interim, turnEnds, drain, stateStore }) => {
    asks(9)
    await interim('Here is the answer', { provenRequest: requestOf(9) })
    await drain()
    asks(10)
    await turnEnds(9)
    const silentPosts = stateStore.silentPosts
    const cardBelow = 1001
    let reads = 0
    stateStore.silentPosts = (...query) => {
      const found = silentPosts(...query)
      if ((reads += 1) === 2) {
        void stateStore.clearSilentPosts(BOT_ID, KEY.externalId, cardBelow)
      }
      return found
    }
    await drain()
    expect(reads).toBe(2)
    stateStore.silentPosts = silentPosts
    await turnEnds(10, 'NO_REPLY')
  })
  expect(posts()).toEqual([['Here is the answer', 'silent']])
})

it('closes an end with no silent post even while the journal cannot be searched', async () => {
  const { run, posts } = await telegramChat()
  await run(async ({ asks, turnEnds, drain, journal }) => {
    asks(9)
    await turnEnds(9)
    journal.read = async () => {
      throw new Error('locked')
    }
    await drain()
    expect(await journal.readOwed(telegramReplyAccount(BOT_ID), null, 50)).toEqual([])
  })
  expect(posts()).toEqual([[expect.stringContaining('No reply was written'), 'rings']])
})

it('rings for a post whose notice could not be remembered, or whose request was answered before a restart', async () => {
  const unreadable = await telegramChat()
  await unreadable.run(async ({ asks, interim, stateStore }) => {
    asks(9)
    stateStore.load = async () => {
      throw new Error('unreadable')
    }
    await interim('Here is the answer', { provenRequest: requestOf(9) })
  })
  expect(unreadable.posts()).toEqual([['Here is the answer', 'rings']])

  const lockedAtEnd = await telegramChat()
  await lockedAtEnd.run(async ({ asks, interim }) => {
    asks(9)
    await interim('Here is the answer', { provenRequest: requestOf(9) })
  })
  await lockedAtEnd.run(async ({ turnEnds, drain, stateStore }) => {
    const load = stateStore.load.bind(stateStore)
    stateStore.load = async () => {
      throw new Error('locked')
    }
    await turnEnds(9, 'NO_REPLY')
    await drain()
    stateStore.load = load
  })
  expect(lockedAtEnd.posts().slice(1)).toEqual([[NOTICE, 'rings', quoting(expect.any(Number))]])

  const restarted = await telegramChat()
  restarted.fake.injectNextError(TOKEN, 'sendMessage', SERVER_ERROR)
  await restarted.run(async ({ asks, interim, turnEnds, journal }) => {
    asks(9)
    await interim('Here is the answer', { provenRequest: requestOf(9) })
    await turnEnds(9, 'Done')
    journal.sent = async () => {
      throw new Error('crashed')
    }
  })
  await restarted.run(async () => {})
  expect(restarted.posts()).toEqual([
    ['Here is the answer', 'silent'],
    ['Done', 'rings'],
    ['Here is the answer', 'rings']
  ])
})

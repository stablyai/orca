import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { BotItem } from '../../shared/bots/bot-items'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { postConnectorReply } from '../connector-cloud/connector-replies'
import { ConnectorAccountTransport } from '../connector-cloud/connector-transport'
import { FakeConnectorCloud } from '../connector-cloud/fake-connector-cloud.test-fixture'
import {
  postBotItemQuestionToOrigin,
  type BotItemQuestionOriginDeps
} from './bot-item-question-origin-post'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'

const bot = {
  id: 'b1',
  name: 'Ada',
  paused: false,
  notifications: { needsPermission: true }
} as Bot
const threadLink = {
  source: 'slack',
  externalId: 'T1:C9:1792.9:U5',
  sessionId: 'chat-1',
  paneKey: 'pane-1',
  bot: { kind: 'bot', botId: 'b1' }
} as ExternalConversationLink
const item = {
  number: 41,
  title: 'Fix flaky upload test',
  question: {
    eventId: 'e6',
    text: 'Build logs show the token ghp_secret.\n\nMerge the fix now or wait for CI?',
    gist: 'Build logs show the token ghp_secret.',
    decisions: [{ question: 'Merge the fix now or wait for CI?' }]
  }
} as BotItem
const record = { uid: 'u1', chatId: 'chat-1', ownerBotId: 'b1', questionEvent: 6 }
const asked = (id: number) =>
  [{ id, kind: 'status', data: { to: 'needs_you' } }] as unknown as BotItemEventRecord[]

function harness(link: ExternalConversationLink | null) {
  const fake = new FakeConnectorCloud()
  const transport = new ConnectorAccountTransport(fake.origin, fake.mintFor('ada'), fake.fetch)
  const notes: string[] = []
  const deps: BotItemQuestionOriginDeps = {
    linkOfChat: async () => link,
    reportFact: async () => ({
      item: { ...record, status: 'needs_you' } as BotItemRecord,
      startedIn: null
    }),
    runningTurn: () => null,
    reply: (body) => postConnectorReply(transport, body, new AbortController().signal, () => 0.5),
    signedOut: () => false,
    note: async (_bot, _chat, _id, text) => notes.push(text),
    now: () => 1_800_000_000_000
  }
  return { fake, deps, notes }
}

describe('postBotItemQuestionToOrigin', () => {
  it('posts one line per ask in the item thread, with only its question lines', async () => {
    const { fake, deps, notes } = harness(threadLink)
    await postBotItemQuestionToOrigin(deps, bot, item, record, asked(7))
    await postBotItemQuestionToOrigin(deps, bot, item, record, asked(7))
    expect(fake.replies.size).toBe(1)
    const [posted] = [...fake.replies.values()] as { text: string; turnFor: string }[]
    expect(posted).toMatchObject({
      text: 'Needs you · #41 Fix flaky upload test: Merge the fix now or wait for CI? Answer on the item in Orca.',
      turnFor: 'none'
    })
    expect(notes).toEqual([])
  })

  it('posts nothing for a chat that answers no thread of the bot, or a DM', async () => {
    for (const link of [
      null,
      { ...threadLink, externalId: 'T1:D7:D7:U5' },
      { ...threadLink, bot: { kind: 'bot-chat', botId: 'b1' } },
      { ...threadLink, bot: { kind: 'bot', botId: 'other' } }
    ] as (ExternalConversationLink | null)[]) {
      const { fake, deps, notes } = harness(link)
      await postBotItemQuestionToOrigin(deps, bot, item, record, asked(7))
      expect(fake.requests).toEqual([])
      expect(notes).toEqual([])
    }
  })
})

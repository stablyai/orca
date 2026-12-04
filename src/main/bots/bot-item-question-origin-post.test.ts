import { describe, expect, it } from 'vitest'
import { postConnectorReply } from '../connector-cloud/connector-replies'
import { ConnectorAccountTransport } from '../connector-cloud/connector-transport'
import { FakeConnectorCloud } from '../connector-cloud/fake-connector-cloud.test-fixture'
import {
  postBotItemQuestionToOrigin,
  type BotItemQuestionOriginDeps
} from './bot-item-question-origin-post'

type Link = Awaited<ReturnType<BotItemQuestionOriginDeps['linkOfChat']>>

const bot = { id: 'b1', paused: false, notifications: { needsPermission: true } }
const threadLink: Link = {
  source: 'slack',
  externalId: 'T1:C9:1792.9:U5',
  sessionId: 'chat-1',
  paneKey: 'pane-1',
  bot: { kind: 'bot', botId: 'b1' }
}
const item = {
  number: 41,
  title: 'Fix flaky upload test',
  question: {
    eventId: 'e6',
    text: 'Build logs show the token ghp_secret.\n\nMerge the fix now or wait for CI?',
    gist: 'Build logs show the token ghp_secret.',
    decisions: [{ question: 'Merge the fix now or wait for CI?', replies: [] }]
  }
}
const record = { uid: 'u1', chatId: 'chat-1', ownerBotId: 'b1', questionEvent: 6 }
// The bot's write: its question comment, then the move to Needs you.
const asked = (comment: number) => [
  { id: comment, kind: 'commented', data: {} },
  { id: comment + 1, kind: 'status', data: { to: 'needs_you' } }
]

function harness(link: Link) {
  const fake = new FakeConnectorCloud()
  const transport = new ConnectorAccountTransport(fake.origin, fake.mintFor('ada'), fake.fetch)
  const notes: string[] = []
  const deps: BotItemQuestionOriginDeps = {
    linkOfChat: async () => link,
    reportFact: async () => ({
      item: { status: 'needs_you', questionEvent: record.questionEvent },
      startedIn: null
    }),
    stillLinked: () => true,
    runningTurn: () => null,
    reply: (body, proceed) =>
      postConnectorReply(transport, body, new AbortController().signal, () => 0.5, proceed),
    signedOut: () => false,
    note: async (_bot, _chat, _id, text) => notes.push(text),
    now: () => 1_800_000_000_000
  }
  return { fake, deps, notes }
}

describe('postBotItemQuestionToOrigin', () => {
  it('posts one line per ask in the item thread, with only its question lines', async () => {
    const { fake, deps, notes } = harness(threadLink)
    await postBotItemQuestionToOrigin(deps, bot, item, record, asked(6))
    await postBotItemQuestionToOrigin(deps, bot, item, record, asked(6))
    expect(fake.replies.size).toBe(1)
    expect([...fake.replies.values()]).toEqual([
      expect.objectContaining({
        text: 'Needs you · #41 Fix flaky upload test: Merge the fix now or wait for CI? Answer on the item in Orca.',
        turnFor: 'none'
      })
    ])
    expect(notes).toEqual([])
  })

  it('posts nothing for a chat that answers no thread of the bot, or a DM', async () => {
    const links: Link[] = [
      null,
      { ...threadLink, externalId: 'T1:D7:D7:U5' },
      { ...threadLink, bot: { kind: 'bot-chat', botId: 'b1' } },
      { ...threadLink, bot: { kind: 'bot', botId: 'other' } }
    ]
    for (const link of links) {
      const { fake, deps, notes } = harness(link)
      await postBotItemQuestionToOrigin(deps, bot, item, record, asked(6))
      expect(fake.requests).toEqual([])
      expect(notes).toEqual([])
    }
  })

  it('never posts a question another write made, such as the owner moving it with a note', async () => {
    const { fake, deps, notes } = harness(threadLink)
    await postBotItemQuestionToOrigin(deps, bot, item, record, asked(3))
    expect(fake.requests).toEqual([])
    expect(notes).toEqual([])
  })
})

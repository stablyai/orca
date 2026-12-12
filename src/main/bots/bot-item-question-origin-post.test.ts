import { describe, expect, it } from 'vitest'
import { ConnectorActionArgs } from '../../shared/connector-action-contract'
import {
  CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE,
  CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE,
  ConnectorDelivery
} from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorActionRequest } from '../connector-cloud/connector-actions'
import { postConnectorReply } from '../connector-cloud/connector-replies'
import { ConnectorAccountTransport } from '../connector-cloud/connector-transport'
import { FakeConnectorCloud } from '../connector-cloud/fake-connector-cloud.test-fixture'
import {
  botItemQuestionCardText,
  botItemQuestionChoices,
  botItemQuestionPostId,
  postBotItemQuestionToOrigin,
  settleBotItemQuestionOrigin,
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
const singleChoiceItem = {
  number: 41,
  title: 'Fix flaky upload test',
  question: {
    eventId: 'e6',
    text: 'Build logs show the token ghp_secret.\n\nMerge the fix now or wait for CI?',
    gist: 'Build logs show the token ghp_secret.',
    decisions: [
      {
        question: 'Merge the fix now or wait for CI?',
        replies: [
          { label: 'Merge now', detail: 'Skips the slow E2E shard', recommended: true },
          { label: 'Wait for CI', recommended: false }
        ]
      }
    ]
  }
}
const record = { uid: 'u1', chatId: 'chat-1', ownerBotId: 'b1', questionEvent: 6 }
const asked = (comment: number) => [
  { id: comment, kind: 'commented', data: {} },
  { id: comment + 1, kind: 'status', data: { to: 'needs_you' } }
]

function harness(
  link: Link,
  features: readonly string[] = [
    'actions',
    CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE,
    CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE
  ]
) {
  const fake = new FakeConnectorCloud()
  const transport = new ConnectorAccountTransport(fake.origin, fake.mintFor('ada'), fake.fetch)
  const acts: ConnectorActionRequest[] = []
  const notes: string[] = []
  const posted = new Map()
  let factStatus: 'needs_you' | 'working' | 'done' | 'canceled' = 'needs_you'
  let factQuestionEvent: number | null = record.questionEvent
  const deps: BotItemQuestionOriginDeps = {
    linkOfChat: async () => link,
    reportFact: async () => ({
      item: { status: factStatus, questionEvent: factQuestionEvent },
      startedIn: null
    }),
    stillLinked: () => true,
    runningTurn: () => null,
    cloudFeatures: () => new Set(features),
    act: async (request) => {
      ConnectorActionArgs.parse(request.args)
      acts.push(request)
      return { ok: true, value: { ok: true, result: { queued: true } } }
    },
    reply: (body, proceed) =>
      postConnectorReply(transport, body, new AbortController().signal, () => 0.5, proceed),
    signedOut: () => false,
    note: async (_bot, _chat, _id, text) => notes.push(text),
    posted,
    now: () => 1_800_000_000_000
  }
  return {
    fake,
    deps,
    acts,
    notes,
    posted,
    setFact: (status: typeof factStatus, questionEvent: number | null) => {
      factStatus = status
      factQuestionEvent = questionEvent
    }
  }
}

describe('postBotItemQuestionToOrigin', () => {
  it('posts a 2-line card with choice buttons and item-ask postId, never leaking comment context or option details', async () => {
    const { deps, acts, notes } = harness(threadLink)
    await postBotItemQuestionToOrigin(deps, bot, singleChoiceItem, record, asked(6))
    expect(acts).toEqual([
      {
        botId: 'b1',
        verb: 'reply',
        conversation: { source: 'slack', externalId: 'T1:C9:1792.9:U5' },
        turnFor: 'none',
        args: {
          postId: 'item-ask:u1:6',
          text: '❓ #41 Fix flaky upload test\nMerge the fix now or wait for CI?\n[Open in Orca](item:41)',
          choices: ['Merge now', 'Wait for CI']
        }
      }
    ])
    expect(acts[0]!.args.text).not.toContain('ghp_secret')
    expect(acts[0]!.args.text).not.toContain('E2E shard')
    expect(notes).toEqual([])
  })

  it('omits choices for multi-question, multi-pick, no options, >75 char / duplicate labels, or older cloud without reply.choices', async () => {
    const cases = [
      {
        label: 'multi-question',
        item: {
          ...singleChoiceItem,
          question: {
            ...singleChoiceItem.question,
            decisions: [
              singleChoiceItem.question.decisions[0]!,
              { question: 'Deploy to staging?', replies: [{ label: 'Yes', recommended: false }] }
            ]
          }
        },
        expectText:
          '❓ #41 Fix flaky upload test\nMerge the fix now or wait for CI? (+1 more)\n[Open in Orca](item:41)',
        features: ['actions', CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE]
      },
      {
        label: 'multi-pick',
        item: {
          ...singleChoiceItem,
          question: {
            ...singleChoiceItem.question,
            decisions: [{ ...singleChoiceItem.question.decisions[0]!, multi: true as const }]
          }
        },
        expectText:
          '❓ #41 Fix flaky upload test\nMerge the fix now or wait for CI?\n[Open in Orca](item:41)',
        features: ['actions', CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE]
      },
      {
        label: 'no options',
        item: {
          ...singleChoiceItem,
          question: {
            ...singleChoiceItem.question,
            decisions: [{ question: 'Merge the fix now or wait for CI?', replies: [] }]
          }
        },
        expectText:
          '❓ #41 Fix flaky upload test\nMerge the fix now or wait for CI?\n[Open in Orca](item:41)',
        features: ['actions', CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE]
      },
      {
        label: '>75 char label',
        item: {
          ...singleChoiceItem,
          question: {
            ...singleChoiceItem.question,
            decisions: [
              {
                question: 'Merge the fix now or wait for CI?',
                replies: [{ label: 'x'.repeat(76), recommended: false }]
              }
            ]
          }
        },
        expectText:
          '❓ #41 Fix flaky upload test\nMerge the fix now or wait for CI?\n[Open in Orca](item:41)',
        features: ['actions', CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE]
      },
      {
        label: 'duplicate trimmed labels',
        item: {
          ...singleChoiceItem,
          question: {
            ...singleChoiceItem.question,
            decisions: [
              {
                question: 'Merge the fix now or wait for CI?',
                replies: [
                  { label: 'Merge', recommended: false },
                  { label: ' Merge ', recommended: false }
                ]
              }
            ]
          }
        },
        expectText:
          '❓ #41 Fix flaky upload test\nMerge the fix now or wait for CI?\n[Open in Orca](item:41)',
        features: ['actions', CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE]
      },
      {
        label: 'older cloud without reply.choices',
        item: singleChoiceItem,
        expectText:
          '❓ #41 Fix flaky upload test\nMerge the fix now or wait for CI?\n[Open in Orca](item:41)',
        features: ['actions']
      }
    ]

    for (const entry of cases) {
      const { deps, acts } = harness(threadLink, entry.features)
      await postBotItemQuestionToOrigin(deps, bot, entry.item, record, asked(6))
      expect(acts, entry.label).toEqual([
        {
          botId: 'b1',
          verb: 'post',
          ref: 'slack:T1:C9:1792.9',
          turnFor: 'none',
          args: {
            postId: 'item-ask:u1:6',
            text: entry.expectText
          }
        }
      ])
    }
  })

  it('truncates question lines past 140 chars and never leaks gist when there are no decisions', () => {
    const longLine = 'a'.repeat(160)
    const text = botItemQuestionCardText({
      number: 7,
      title: 'Long ask',
      question: {
        eventId: 'e1',
        text: 'secret context',
        gist: 'secret context',
        decisions: [{ question: longLine, replies: [] }]
      }
    })
    const [, questionLine] = text.split('\n')
    expect(questionLine!.length).toBe(140)
    expect(questionLine!.endsWith('…')).toBe(true)

    const noDecisions = botItemQuestionCardText({
      number: 7,
      title: 'Look here',
      question: { eventId: 'e1', text: 'secret context', gist: 'secret context', decisions: [] }
    })
    expect(noDecisions).toBe('❓ #7 Look here\n[Open in Orca](item:7)')
    expect(botItemQuestionChoices({ question: null })).toBeUndefined()
    expect(botItemQuestionPostId('u1', 6)).toBe('item-ask:u1:6')
  })

  it('edits the posted card in place when settled in Orca, sending clearChoices only to clouds with reply.choices.ref', async () => {
    const modern = harness(threadLink, [
      'actions',
      CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE,
      CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE
    ])
    await postBotItemQuestionToOrigin(modern.deps, bot, singleChoiceItem, record, asked(6))
    await settleBotItemQuestionOrigin(modern.deps, 'u1', 6, 'answered')
    // Second settle is a no-op (never loops or double-edits).
    await settleBotItemQuestionOrigin(modern.deps, 'u1', 6, 'done')

    expect(modern.acts).toHaveLength(2)
    expect(modern.acts[1]).toEqual({
      botId: 'b1',
      verb: 'edit',
      ref: 'slack:T1:C9:1792.9:post-item-ask%3Au1%3A6',
      args: {
        text: '❓ #41 Fix flaky upload test · ✓ Answered in Orca',
        clearChoices: true
      }
    })

    // Older cloud without reply.choices.ref omits clearChoices.
    const older = harness(threadLink, ['actions', CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE])
    await postBotItemQuestionToOrigin(older.deps, bot, singleChoiceItem, record, asked(6))
    await settleBotItemQuestionOrigin(older.deps, 'u1', 6, 'canceled')
    expect(older.acts[1]).toEqual({
      botId: 'b1',
      verb: 'edit',
      ref: 'slack:T1:C9:1792.9:post-item-ask%3Au1%3A6',
      args: {
        text: '❓ #41 Fix flaky upload test · Canceled'
      }
    })
  })

  it('never edits when no post was sent for that ask', async () => {
    const { deps, acts } = harness(threadLink)
    await settleBotItemQuestionOrigin(deps, 'u1', 6, 'answered')
    expect(acts).toEqual([])
  })

  it('posts nothing for a chat that answers no thread of the bot, a DM, or another write', async () => {
    const links: Link[] = [
      null,
      { ...threadLink, externalId: 'T1:D7:D7:U5' },
      { ...threadLink, bot: { kind: 'bot-chat', botId: 'b1' } },
      { ...threadLink, bot: { kind: 'bot', botId: 'other' } }
    ]
    for (const link of links) {
      const { fake, deps, acts, notes } = harness(link)
      await postBotItemQuestionToOrigin(deps, bot, singleChoiceItem, record, asked(6))
      expect(acts).toEqual([])
      expect(fake.requests).toEqual([])
      expect(notes).toEqual([])
    }

    const otherWrite = harness(threadLink)
    await postBotItemQuestionToOrigin(otherWrite.deps, bot, singleChoiceItem, record, asked(3))
    expect(otherWrite.acts).toEqual([])
  })

  it('accepts optional delivery choice and clearChoices in machine schemas', () => {
    expect(CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE).toBe('reply.choices.ref')
    const delivery = {
      deliveryId: 'd1',
      expiresAt: 1_800_000_000_000,
      conversation: { source: 'slack', externalId: 'T1:C9:1792.9:U5' },
      kind: 'send',
      text: 'Merge now',
      choice: { postId: 'item-ask:u1:6', index: 0 }
    }
    expect(ConnectorDelivery.parse(delivery)).toMatchObject({
      choice: { postId: 'item-ask:u1:6', index: 0 }
    })
  })
})

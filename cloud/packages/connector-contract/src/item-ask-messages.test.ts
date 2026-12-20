import { describe, expect, it } from 'vitest'
import {
  CONNECTOR_CLOUD_FEATURES,
  CONNECTOR_FEATURES,
  CONNECTOR_ITEM_ASK_CARD_FEATURE,
  CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE,
  CONNECTOR_ITEM_ASK_LIMITS,
  CONNECTOR_PATHS,
  ConnectorDeliverySchema,
  ConnectorItemAskSyncRequestSchema,
  ConnectorItemAskSyncResponseSchema,
  ConnectorPollResponseSchema
} from './index.js'

const slackConversation = { source: 'slack' as const, externalId: 'T1:C1:1800000000.000100:U0BOT' }
const deliveryConversation = { source: 'slack' as const, externalId: 'item-ask:u1:10' }

function maxOpenSyncRequest() {
  return {
    v: 1 as const,
    state: 'open' as const,
    botId: 'bot-1',
    itemUid: 'item-uid-1',
    cycle: 10,
    askEventId: 12,
    revision: 3,
    conversation: slackConversation,
    itemNumber: CONNECTOR_ITEM_ASK_LIMITS.maxItemNumber,
    title: 't'.repeat(CONNECTOR_ITEM_ASK_LIMITS.maxTitleChars),
    content: {
      mode: 'structured' as const,
      questions: Array.from({ length: CONNECTOR_ITEM_ASK_LIMITS.maxQuestions }, (_, q) => ({
        prompt: `q${q}-${'p'.repeat(CONNECTOR_ITEM_ASK_LIMITS.maxPromptChars - 3)}`,
        headLength: CONNECTOR_ITEM_ASK_LIMITS.maxPromptChars,
        options: Array.from({ length: CONNECTOR_ITEM_ASK_LIMITS.maxOptions }, (_, o) => ({
          label: `o${o}-${'l'.repeat(CONNECTOR_ITEM_ASK_LIMITS.maxOptionLabelChars - 3)}`,
          detail: 'd'.repeat(CONNECTOR_ITEM_ASK_LIMITS.maxOptionDetailChars),
          rawLabelLength: CONNECTOR_ITEM_ASK_LIMITS.maxOptionLabelChars
        })),
        recommended: CONNECTOR_ITEM_ASK_LIMITS.maxOptions - 1,
        multi: q % 2 === 1
      }))
    }
  }
}

function baseItemAnswer(extra: Record<string, unknown> = {}) {
  return {
    deliveryId: 'del-1',
    seq: 1,
    expiresAt: 1_900_000_000_000,
    conversation: deliveryConversation,
    kind: 'item_answer' as const,
    botId: 'bot-1',
    itemUid: 'item-uid-1',
    cycle: 10,
    askEventId: 10,
    revision: 1,
    interactionId: 'view-123',
    originConversation: slackConversation,
    actor: { userId: 'U123', role: 'owner' as const, name: 'Brennan' },
    answer: {
      mode: 'structured' as const,
      answers: [{ optionIndices: [0] }]
    },
    ...extra
  }
}

describe('item-ask contract', () => {
  it('defines item.ask.card and /v1/connector/item-asks without advertising the feature yet', () => {
    expect(CONNECTOR_ITEM_ASK_CARD_FEATURE).toBe('item.ask.card')
    expect(CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE).toBe('item.ask.card.refresh')
    expect(CONNECTOR_PATHS.itemAsks).toBe('/v1/connector/item-asks')
    expect(CONNECTOR_FEATURES).not.toContain(CONNECTOR_ITEM_ASK_CARD_FEATURE)
    expect(CONNECTOR_CLOUD_FEATURES).not.toContain(CONNECTOR_ITEM_ASK_CARD_FEATURE)
    expect(CONNECTOR_FEATURES).not.toContain(CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE)
    expect(CONNECTOR_CLOUD_FEATURES).not.toContain(CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE)
  })

  it('accepts open sync requests at exact max bounds and rejects +1 over every limit', () => {
    const valid = maxOpenSyncRequest()
    expect(ConnectorItemAskSyncRequestSchema.safeParse(valid).success).toBe(true)

    // > 5 questions
    expect(
      ConnectorItemAskSyncRequestSchema.safeParse({
        ...valid,
        content: {
          mode: 'structured',
          questions: [...valid.content.questions, { prompt: 'extra', options: [] }]
        }
      }).success
    ).toBe(false)

    // > 8 options
    const tooManyOptions = structuredClone(valid)
    tooManyOptions.content.questions[0]!.options.push({
      label: 'extra',
      detail: 'd',
      rawLabelLength: CONNECTOR_ITEM_ASK_LIMITS.maxOptionLabelChars
    })
    expect(ConnectorItemAskSyncRequestSchema.safeParse(tooManyOptions).success).toBe(false)

    // > 500-char prompt
    const longPrompt = structuredClone(valid)
    longPrompt.content.questions[0]!.prompt = 'p'.repeat(
      CONNECTOR_ITEM_ASK_LIMITS.maxPromptChars + 1
    )
    expect(ConnectorItemAskSyncRequestSchema.safeParse(longPrompt).success).toBe(false)

    // > 150-char label
    const longLabel = structuredClone(valid)
    longLabel.content.questions[0]!.options[0]!.label = 'l'.repeat(
      CONNECTOR_ITEM_ASK_LIMITS.maxOptionLabelChars + 1
    )
    expect(ConnectorItemAskSyncRequestSchema.safeParse(longLabel).success).toBe(false)

    // > 500-char detail
    const longDetail = structuredClone(valid)
    longDetail.content.questions[0]!.options[0]!.detail = 'd'.repeat(
      CONNECTOR_ITEM_ASK_LIMITS.maxOptionDetailChars + 1
    )
    expect(ConnectorItemAskSyncRequestSchema.safeParse(longDetail).success).toBe(false)

    // > 8,000-char prose cap
    expect(
      ConnectorItemAskSyncRequestSchema.safeParse({
        ...valid,
        content: { mode: 'prose', text: 'x'.repeat(CONNECTOR_ITEM_ASK_LIMITS.maxTextChars) }
      }).success
    ).toBe(true)
    expect(
      ConnectorItemAskSyncRequestSchema.safeParse({
        ...valid,
        content: { mode: 'prose', text: 'x'.repeat(CONNECTOR_ITEM_ASK_LIMITS.maxTextChars + 1) }
      }).success
    ).toBe(false)

    // > 2,147,483,647 itemNumber
    expect(
      ConnectorItemAskSyncRequestSchema.safeParse({
        ...valid,
        itemNumber: CONNECTOR_ITEM_ASK_LIMITS.maxItemNumber + 1
      }).success
    ).toBe(false)
  })

  it('rejects invalid sync invariants and accepts terminal sync and responses', () => {
    const valid = maxOpenSyncRequest()

    // askEventId < cycle
    expect(
      ConnectorItemAskSyncRequestSchema.safeParse({ ...valid, cycle: 12, askEventId: 11 }).success
    ).toBe(false)

    // duplicate prompts
    expect(
      ConnectorItemAskSyncRequestSchema.safeParse({
        ...valid,
        content: {
          mode: 'structured',
          questions: [
            { prompt: 'Same?', options: [] },
            { prompt: 'Same?', options: [] }
          ]
        }
      }).success
    ).toBe(false)

    // duplicate option labels and out-of-range recommended
    expect(
      ConnectorItemAskSyncRequestSchema.safeParse({
        ...valid,
        content: {
          mode: 'structured',
          questions: [{ prompt: 'Pick one', options: [{ label: 'A' }, { label: 'A' }] }]
        }
      }).success
    ).toBe(false)
    expect(
      ConnectorItemAskSyncRequestSchema.safeParse({
        ...valid,
        content: {
          mode: 'structured',
          questions: [{ prompt: 'Pick one', options: [{ label: 'A' }], recommended: 1 }]
        }
      }).success
    ).toBe(false)

    // non-slack conversation rejected
    expect(
      ConnectorItemAskSyncRequestSchema.safeParse({
        ...valid,
        conversation: { source: 'github', externalId: 'owner/repo#1' }
      }).success
    ).toBe(false)

    // terminal sync (optional title/itemNumber for ZDR close, no content required)
    const terminalBase = {
      v: 1,
      state: 'terminal',
      botId: 'bot-1',
      itemUid: 'item-uid-1',
      cycle: 10,
      revision: 4,
      conversation: slackConversation,
      reason: 'continue_in_orca'
    }
    expect(ConnectorItemAskSyncRequestSchema.safeParse(terminalBase).success).toBe(true)
    expect(
      ConnectorItemAskSyncRequestSchema.safeParse({
        ...terminalBase,
        title: 't'.repeat(CONNECTOR_ITEM_ASK_LIMITS.maxTitleChars),
        itemNumber: CONNECTOR_ITEM_ASK_LIMITS.maxItemNumber
      }).success
    ).toBe(true)
    expect(
      ConnectorItemAskSyncRequestSchema.safeParse({
        ...terminalBase,
        title: 't'.repeat(CONNECTOR_ITEM_ASK_LIMITS.maxTitleChars + 1)
      }).success
    ).toBe(false)
    expect(
      ConnectorItemAskSyncRequestSchema.safeParse({
        ...terminalBase,
        itemNumber: 0
      }).success
    ).toBe(false)

    // open refresh flag and poll refillItemAsks signal
    expect(
      ConnectorItemAskSyncRequestSchema.safeParse({ ...valid, refresh: true }).success
    ).toBe(true)
    expect(
      ConnectorItemAskSyncRequestSchema.safeParse({ ...valid, refresh: false }).success
    ).toBe(false)
    expect(
      ConnectorPollResponseSchema.safeParse({
        v: 1,
        serverNow: 1_900_000_000_000,
        holdMs: 1_000,
        deliveries: [],
        refillItemAsks: true
      }).success
    ).toBe(true)
    expect(
      ConnectorPollResponseSchema.safeParse({
        v: 1,
        serverNow: 1_900_000_000_000,
        holdMs: 1_000,
        deliveries: [],
        refillItemAsks: false
      }).success
    ).toBe(false)

    expect(
      ConnectorItemAskSyncResponseSchema.safeParse({
        status: 'retired',
        cycle: 10,
        revision: 4,
        receiptId: 'item-ask-post-1',
        futureField: 'ignored-by-older-reader'
      }).success
    ).toBe(true)
  })

  it('validates typed item_answer deliveries and strips unknown fields for old-reader compatibility', () => {
    const parsed = ConnectorDeliverySchema.parse(
      baseItemAnswer({
        futureField: 'kept-compatible',
        answer: {
          mode: 'structured',
          answers: [
            { optionIndices: [0, 2], text: 'also check staging' },
            { optionIndices: [], text: 'custom answer' }
          ]
        }
      })
    )
    expect(parsed.kind).toBe('item_answer')
    expect('futureField' in parsed).toBe(false)

    // prose answer at exact 8,000-char cap passes; +1 fails
    expect(
      ConnectorDeliverySchema.safeParse(
        baseItemAnswer({
          answer: { mode: 'prose', text: 'a'.repeat(CONNECTOR_ITEM_ASK_LIMITS.maxTextChars) }
        })
      ).success
    ).toBe(true)
    expect(
      ConnectorDeliverySchema.safeParse(
        baseItemAnswer({
          answer: { mode: 'prose', text: 'a'.repeat(CONNECTOR_ITEM_ASK_LIMITS.maxTextChars + 1) }
        })
      ).success
    ).toBe(false)

    // empty structured decision (neither optionIndices nor text) rejected
    expect(
      ConnectorDeliverySchema.safeParse(
        baseItemAnswer({ answer: { mode: 'structured', answers: [{ optionIndices: [] }] } })
      ).success
    ).toBe(false)

    // duplicate option index or index >= 8 rejected
    expect(
      ConnectorDeliverySchema.safeParse(
        baseItemAnswer({ answer: { mode: 'structured', answers: [{ optionIndices: [1, 1] }] } })
      ).success
    ).toBe(false)
    expect(
      ConnectorDeliverySchema.safeParse(
        baseItemAnswer({ answer: { mode: 'structured', answers: [{ optionIndices: [8] }] } })
      ).success
    ).toBe(false)

    // combined structured text > 8,000 chars rejected
    expect(
      ConnectorDeliverySchema.safeParse(
        baseItemAnswer({
          answer: {
            mode: 'structured',
            answers: [
              { optionIndices: [], text: 'a'.repeat(5_000) },
              { optionIndices: [], text: 'b'.repeat(3_001) }
            ]
          }
        })
      ).success
    ).toBe(false)

    // askEventId < cycle rejected
    expect(
      ConnectorDeliverySchema.safeParse(baseItemAnswer({ cycle: 10, askEventId: 9 })).success
    ).toBe(false)
  })
})

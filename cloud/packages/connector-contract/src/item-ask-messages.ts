import { z } from 'zod'
import { CONNECTOR_LIMITS } from './connector-limits.js'
import { ViaAccountSchema } from './share-messages.js'

// Host-only item-ask sync and typed item_answer delivery contract (Item #1470).
// Used only when both peers advertise CONNECTOR_ITEM_ASK_CARD_FEATURE.

// Both peers list this once the host-only item-ask sync and typed item_answer delivery are active.
// Kept out of CONNECTOR_FEATURES and CONNECTOR_CLOUD_FEATURES until activation.
export const CONNECTOR_ITEM_ASK_CARD_FEATURE = 'item.ask.card'
// Listed by a host that periodically refreshes open Slack question cards and handles poll refills.
export const CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE = 'item.ask.card.refresh'

export const CONNECTOR_ITEM_ASK_LIMITS = {
  maxQuestions: 5,
  maxOptions: 8,
  maxPromptChars: 500,
  maxOptionLabelChars: 150,
  maxOptionDetailChars: 500,
  maxTextChars: 8_000,
  maxTitleChars: 200,
  maxItemNumber: 2_147_483_647,
  maxIdChars: 128
} as const

const L = CONNECTOR_ITEM_ASK_LIMITS
const OpaqueIdSchema = z.string().min(1).max(L.maxIdChars)
const PositiveIntSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)

function distinct<T>(values: readonly T[]): boolean {
  return new Set(values).size === values.length
}

export const ConnectorItemAskConversationSchema = z.object({
  source: z.literal('slack'),
  externalId: OpaqueIdSchema
})
export type ConnectorItemAskConversation = z.infer<typeof ConnectorItemAskConversationSchema>

export const ConnectorItemAskOptionSchema = z.object({
  label: z.string().trim().min(1).max(L.maxOptionLabelChars),
  detail: z.string().trim().min(1).max(L.maxOptionDetailChars).optional(),
  // Unredacted label length for conservative 8,000-char answer-budget validation without raw hidden text.
  rawLabelLength: z.number().int().min(1).max(L.maxOptionLabelChars).optional()
})
export type ConnectorItemAskOption = z.infer<typeof ConnectorItemAskOptionSchema>

export const ConnectorItemAskQuestionSchema = z
  .object({
    prompt: z.string().trim().min(1).max(L.maxPromptChars),
    // Unredacted heading length for conservative 8,000-char answer-budget validation.
    headLength: z.number().int().nonnegative().max(L.maxPromptChars).optional(),
    options: z.array(ConnectorItemAskOptionSchema).max(L.maxOptions),
    recommended: z.number().int().min(0).optional(),
    multi: z.boolean().optional()
  })
  .refine(
    (question) =>
      question.recommended === undefined || question.recommended < question.options.length
  )
  .refine((question) => distinct(question.options.map((option) => option.label)))
export type ConnectorItemAskQuestion = z.infer<typeof ConnectorItemAskQuestionSchema>

// Redacted item question payload carried to the connector; excludes context, attachments and URLs.
export const ConnectorItemAskContentSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('structured'),
    questions: z
      .array(ConnectorItemAskQuestionSchema)
      .min(1)
      .max(L.maxQuestions)
      .refine((questions) => distinct(questions.map((question) => question.prompt)))
  }),
  z.object({
    mode: z.literal('prose'),
    text: z.string().trim().min(1).max(L.maxTextChars)
  })
])
export type ConnectorItemAskContent = z.infer<typeof ConnectorItemAskContentSchema>

export const CONNECTOR_ITEM_ASK_TERMINAL_REASONS = [
  'answered',
  'continue_in_orca',
  'done',
  'canceled',
  'moved_on'
] as const
export type ConnectorItemAskTerminalReason = (typeof CONNECTOR_ITEM_ASK_TERMINAL_REASONS)[number]

const SyncBaseFields = {
  v: z.literal(1),
  botId: OpaqueIdSchema,
  itemUid: OpaqueIdSchema,
  cycle: PositiveIntSchema,
  revision: PositiveIntSchema,
  conversation: ConnectorItemAskConversationSchema
}

// POST /v1/connector/item-asks: host-only sync of one item-ask cycle (open or terminal retirement).
export const ConnectorItemAskSyncRequestSchema = z.discriminatedUnion('state', [
  z
    .object({
      ...SyncBaseFields,
      state: z.literal('open'),
      askEventId: PositiveIntSchema,
      itemNumber: z.number().int().min(1).max(L.maxItemNumber),
      title: z.string().trim().min(1).max(L.maxTitleChars),
      content: ConnectorItemAskContentSchema,
      refresh: z.literal(true).optional()
    })
    .refine((request) => request.askEventId >= request.cycle),
  z.object({
    ...SyncBaseFields,
    state: z.literal('terminal'),
    reason: z.enum(CONNECTOR_ITEM_ASK_TERMINAL_REASONS),
    title: z.string().trim().min(1).max(L.maxTitleChars).optional(),
    itemNumber: z.number().int().min(1).max(L.maxItemNumber).optional()
  })
])
export type ConnectorItemAskSyncRequest = z.infer<typeof ConnectorItemAskSyncRequestSchema>

export const CONNECTOR_ITEM_ASK_SYNC_STATUSES = [
  'queued',
  'posted',
  'retired',
  'stale',
  'active_cycle_conflict',
  'failed'
] as const
export type ConnectorItemAskSyncStatus = (typeof CONNECTOR_ITEM_ASK_SYNC_STATUSES)[number]

export const ConnectorItemAskSyncResponseSchema = z.object({
  status: z.enum(CONNECTOR_ITEM_ASK_SYNC_STATUSES),
  cycle: PositiveIntSchema,
  revision: PositiveIntSchema,
  receiptId: OpaqueIdSchema.optional(),
  error: z.string().min(1).max(L.maxPromptChars).optional()
})
export type ConnectorItemAskSyncResponse = z.infer<typeof ConnectorItemAskSyncResponseSchema>

// Who submitted an item_answer in Slack, for host owner/share/member attribution.
export const ConnectorItemAnswerActorSchema = z.object({
  userId: z.string().min(1).max(CONNECTOR_LIMITS.maxBotIdLength),
  role: z.enum(['owner', 'member']),
  name: z.string().min(1).max(CONNECTOR_LIMITS.maxDisplayTextLength).optional(),
  viaAccount: ViaAccountSchema
})
export type ConnectorItemAnswerActor = z.infer<typeof ConnectorItemAnswerActorSchema>

export const ConnectorItemAnswerEntrySchema = z
  .object({
    optionIndices: z
      .array(
        z
          .number()
          .int()
          .min(0)
          .max(L.maxOptions - 1)
      )
      .max(L.maxOptions)
      .refine(distinct),
    text: z.string().trim().min(1).max(L.maxTextChars).optional()
  })
  .refine((entry) => entry.optionIndices.length > 0 || entry.text !== undefined)
export type ConnectorItemAnswerEntry = z.infer<typeof ConnectorItemAnswerEntrySchema>

export const ConnectorItemAnswerPayloadSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('structured'),
    answers: z
      .array(ConnectorItemAnswerEntrySchema)
      .min(1)
      .max(L.maxQuestions)
      .refine(
        (answers) =>
          answers.reduce((sum, entry) => sum + (entry.text?.length ?? 0), 0) <= L.maxTextChars
      )
  }),
  z.object({
    mode: z.literal('prose'),
    text: z.string().trim().min(1).max(L.maxTextChars)
  })
])
export type ConnectorItemAnswerPayload = z.infer<typeof ConnectorItemAnswerPayloadSchema>

export const ItemAnswerFields = {
  botId: OpaqueIdSchema,
  itemUid: OpaqueIdSchema,
  cycle: PositiveIntSchema,
  askEventId: PositiveIntSchema,
  revision: PositiveIntSchema,
  interactionId: OpaqueIdSchema,
  originConversation: ConnectorItemAskConversationSchema,
  actor: ConnectorItemAnswerActorSchema,
  answer: ConnectorItemAnswerPayloadSchema
}

export function isValidItemAnswer(delivery: { cycle: number; askEventId: number }): boolean {
  return delivery.askEventId >= delivery.cycle
}

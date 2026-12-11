import * as z from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import { BotGroupDisplayPlacementSchema } from '../../../../../shared/bots/bot-group-display-placement'

const RoutingPlan = lazyZodSchema(() =>
  z.object({
    classifyTopic: z.boolean(),
    selectRecipients: z.boolean(),
    routerBotId: z.string(),
    sessionId: z.string(),
    revision: z.number(),
    addressedRecipientIds: z.array(z.string()).optional(),
    fallback: z.array(z.object({ id: z.string(), session: z.string() }))
  })
)

const Receipt = lazyZodSchema(() =>
  z.discriminatedUnion('stage', [
    z.object({ stage: z.literal('pending'), plan: RoutingPlan }),
    z.object({ stage: z.literal('running'), plan: RoutingPlan, expires: z.number() }),
    z.object({
      stage: z.literal('decided'),
      plan: RoutingPlan,
      audience: z.array(z.string()),
      placement: BotGroupDisplayPlacementSchema.optional()
    }),
    z.object({
      stage: z.literal('reserved'),
      remoteBodies: z.array(z.tuple([z.string(), z.string()]))
    }),
    z.object({ stage: z.literal('done') })
  ])
)

export const BotGroupRoutingField = lazyZodSchema(() =>
  z.object({
    routing: z.object({ operationId: z.string(), receipt: Receipt }).optional().catch(undefined)
  })
)

export type BotGroupRoutingPlan = z.infer<typeof RoutingPlan>
export type BotGroupRoutingReceipt = z.infer<typeof Receipt>
export type BotGroupRoutingRecord = NonNullable<z.infer<typeof BotGroupRoutingField>['routing']>

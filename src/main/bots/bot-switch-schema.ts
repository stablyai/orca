import { AgentSessionChangeOriginSchema } from '../../shared/agent-session/journal/agent-session-status-row-schemas'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { SetTargetSelectionParams } from '../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'

export const Journal = lazyZodSchema(() => {
  const pick = SetTargetSelectionParams.shape.targetSelection
    .unwrap()
    .extend({
      modelLabel: z.string().optional(),
      changedBy: AgentSessionChangeOriginSchema.optional(),
      botChatOnly: z.literal(true).optional()
    })
    .nullable()
  return z.strictObject({
    id: z.uuid(),
    bot: z.string().min(1),
    rows: z.array(
      z.strictObject({
        session: z.string().min(1),
        provider: z.string(),
        before: pick,
        planned: pick
      })
    )
  })
})

export type Batch = z.infer<typeof Journal>

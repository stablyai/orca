import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Where a chat went. `locked`: the other computer has not said yet whether it arrived. */
export const AgentSessionMovedToSchema = lazyZodSchema(() =>
  z.object({
    state: z.enum(['locked', 'moved']),
    label: z.string().min(1),
    workspaceId: z.string().min(1),
    installationId: z.string().min(1),
    sessionId: z.string().min(1),
    /** It goes along with its bot, which alone says how that stands. */
    withBot: z.literal(true).optional()
  })
)
export type AgentSessionMovedTo = Readonly<z.infer<typeof AgentSessionMovedToSchema>>

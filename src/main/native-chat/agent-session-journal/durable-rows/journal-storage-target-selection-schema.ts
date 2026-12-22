import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { AgentSessionChangeOriginSchema } from '../../../../shared/agent-session/journal/agent-session-status-row-schemas'

// The agent and settings a saved submission was sent with.
export const storedTargetSelection = lazyZodSchema(() =>
  z
    .object({
      agent: z.string(),
      options: z.record(z.string(), z.string()).optional(),
      permissionMode: z.string().optional(),
      modelLabel: z.string().optional(),
      changedBy: AgentSessionChangeOriginSchema.optional()
    })
    .optional()
)

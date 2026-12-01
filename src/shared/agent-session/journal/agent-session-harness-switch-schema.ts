import { z } from 'zod'

export const AgentJournalHarnessSwitchSchema = z.object({
  fromAgent: z.string().min(1),
  toAgent: z.string().min(1),
  toModel: z.string().min(1).optional()
})

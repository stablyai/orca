import { z } from 'zod'

/** Goes in `EngineConfig.options.triage`. */
export const triageOptions = z.strictObject({
  enabled: z.boolean().default(true),
  command: z.string().min(1).default('claude'),
  model: z.string().min(1).optional(),
  timeoutMs: z.number().int().positive().default(300_000),
  /** At most one triage per ticket in this many minutes. */
  perTicketMinutes: z.number().positive().default(60),
  /** Passed to the agent, which stops once it has spent this much. */
  maxCostPerRun: z.number().positive().default(1),
  /** No triage starts once this much was spent in the last `budgetWindowHours`. */
  maxCost: z.number().nonnegative().default(10),
  budgetWindowHours: z.number().positive().default(24),
  /** Runs with the message on stdin and QUIBO_TICKET_* in the environment, to reach the org lead. */
  leadCommand: z.array(z.string().min(1)).min(1).optional(),
  /** Fake runner only: the verdict and cost its triage returns. */
  fake: z
    .object({
      action: z.enum(['retry', 'requeue', 'diagnose']),
      diagnosis: z.string(),
      fix: z.string().optional(),
      leadMessage: z.string().optional()
    })
    .optional(),
  fakeCost: z.number().nonnegative().default(0)
})

export type TriageOptions = z.infer<typeof triageOptions>

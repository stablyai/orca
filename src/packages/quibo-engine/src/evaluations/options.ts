import { z } from 'zod'

/** Goes in `EngineConfig.options.evaluations`. A person may always start one; nothing else does. */
export const evaluationOptions = z.strictObject({
  /** Also evaluates tickets that become done while this engine runs. Never older ones. */
  automatic: z.boolean().default(false),
  command: z.string().min(1).default('claude'),
  model: z.string().min(1).optional(),
  timeoutMs: z.number().int().positive().default(300_000),
  /** Passed to the agent, which stops once it has spent this much. */
  maxCostPerRun: z.number().positive().default(0.5),
  /** No evaluation starts once this much was spent in the last `budgetWindowHours`. */
  maxCost: z.number().nonnegative().default(3),
  budgetWindowHours: z.number().positive().default(24),
  /** Diff text sent to the agent; the rest is cut and the result marked partial. */
  maxDiffChars: z.number().int().positive().default(150_000),
  /** Fake runner only: what its agent says, and what that cost. */
  fakeAnswer: z.string().optional(),
  fakeCost: z.number().nonnegative().default(0)
})

export type EvaluationOptions = z.infer<typeof evaluationOptions>

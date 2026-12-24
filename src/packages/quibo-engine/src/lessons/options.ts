import { isAbsolute } from 'node:path'
import { z } from 'zod'

/** Goes in `EngineConfig.options.lessons`. Nothing is written without a `file`. */
export const lessonOptions = z.strictObject({
  /** The organisation's lessons file, on this computer. Its folder has to exist. */
  file: z.string().refine(isAbsolute, 'Use an absolute path').optional(),
  command: z.string().min(1).default('claude'),
  model: z.string().min(1).optional(),
  timeoutMs: z.number().int().positive().default(300_000),
  /** Passed to the agent, which stops once it has spent this much. */
  maxCostPerRun: z.number().positive().default(0.5),
  /** No lesson is written once this much was spent in the last `budgetWindowHours`. */
  maxCost: z.number().nonnegative().default(3),
  budgetWindowHours: z.number().positive().default(24),
  /** Fake runner only: what its agent says, and what that cost. */
  fakeAnswer: z.string().optional(),
  fakeCost: z.number().nonnegative().default(0)
})

export type LessonOptions = z.infer<typeof lessonOptions>

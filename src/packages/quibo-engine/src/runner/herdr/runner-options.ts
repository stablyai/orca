import { isAbsolute } from 'node:path'
import { z } from 'zod'

export const herdrRunnerOptions = z.strictObject({
  /** Holds one record per session, and the ticket worktrees. */
  stateDir: z.string().refine(isAbsolute, 'stateDir must be absolute'),
  cliPath: z.string().min(1).optional(),
  /** A named Herdr server session; the default one when unset. */
  session: z
    .string()
    .regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/)
    .optional(),
  agent: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/)
    .default('claude'),
  baseBranch: z
    .string()
    .regex(/^[^-\s][^\s]*$/)
    .optional(),
  remote: z
    .string()
    .regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/)
    .default('origin'),
  pollMs: z.number().int().positive().default(5000)
})

export type HerdrRunnerOptions = z.infer<typeof herdrRunnerOptions>

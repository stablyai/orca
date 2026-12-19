import { isAbsolute } from 'node:path'
import { z } from 'zod'

export const orcaRunnerOptions = z.strictObject({
  /** Holds one record per session. */
  stateDir: z.string().refine(isAbsolute, 'stateDir must be absolute'),
  cliPath: z.string().min(1).optional(),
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
  setup: z.enum(['run', 'skip', 'inherit']).default('skip'),
  pollMs: z.number().int().positive().default(5000)
})

export type OrcaRunnerOptions = z.infer<typeof orcaRunnerOptions>

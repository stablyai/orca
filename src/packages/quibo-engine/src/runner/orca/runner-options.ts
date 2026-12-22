import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { DEFAULT_GENERATE_SCRIPTS } from './deliver-branch'

export const orcaRunnerOptions = z.strictObject({
  /** Holds one record per session. */
  stateDir: z.string().refine(isAbsolute, 'stateDir must be absolute'),
  cliPath: z.string().min(1).optional(),
  /** The Quibo app's userData folder, passed to the CLI as ORCA_USER_DATA_PATH. */
  userDataPath: z.string().refine(isAbsolute, 'userDataPath must be absolute').optional(),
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
  /** package.json scripts run before pushing, so checked-in bundles match the merged branch. */
  generateScripts: z
    .array(z.string().regex(/^[^-\s][^\s]*$/))
    .default(() => [...DEFAULT_GENERATE_SCRIPTS]),
  /** IANA zone of the host the agents run on; reset times with no zone are read in it. */
  hostTimeZone: z
    .string()
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: zone })
        return true
      } catch {
        return false
      }
    }, 'hostTimeZone must be an IANA time zone')
    .optional(),
  /** How long one permission prompt may stay open before the run counts as blocked. */
  permissionGraceMs: z.number().int().nonnegative().default(180_000),
  pollMs: z.number().int().positive().default(5000)
})

export type OrcaRunnerOptions = z.infer<typeof orcaRunnerOptions>

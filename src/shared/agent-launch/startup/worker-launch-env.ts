import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const WORKER_LAUNCH_ENV_MAX_CHARACTERS = 32_768
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
/** These make the shell or loader run other code before the agent and its permission apply. */
const RUNS_CODE_AT_START =
  /^(?:BASH_ENV|ZDOTDIR|PROMPT_COMMAND|LD_(?:PRELOAD|AUDIT|LIBRARY_PATH)|DYLD_\w+)$/i

/** Why a variable is refused, never quoting its value; null when a worker may start with it. */
export function workerLaunchEnvRefusal(name: string, value: string): string | null {
  // Assigning `__proto__` to a plain object would drop the variable silently.
  if (!ENV_NAME.test(name) || name === '__proto__') {
    return 'is not a valid environment variable name'
  }
  // Orca addresses the worker and its Dispatch through these.
  if (name.toUpperCase().startsWith('ORCA_')) {
    return 'is reserved for Orca'
  }
  if (RUNS_CODE_AT_START.test(name)) {
    return 'can run code before the agent starts, so it cannot be set here'
  }
  return value.includes('\0') ? 'has a value with a NUL character' : null
}

/** A worker's own variables for this launch, laid over the agent's saved ones. */
export const WorkerLaunchEnv = lazyZodSchema(() =>
  z.record(z.string(), z.string()).superRefine((env, ctx) => {
    let characters = 0
    for (const [name, value] of Object.entries(env)) {
      characters += name.length + value.length + 2
      const refusal = workerLaunchEnvRefusal(name, value)
      if (refusal) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `--env: ${name} ${refusal}` })
      }
    }
    if (characters > WORKER_LAUNCH_ENV_MAX_CHARACTERS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `--env: the variables must total at most ${WORKER_LAUNCH_ENV_MAX_CHARACTERS} characters`
      })
    }
  })
)

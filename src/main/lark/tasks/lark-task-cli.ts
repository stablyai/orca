import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { runProcess } from '@orca/process-host'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import type { LarkError } from '#shared/work-items/lark-tasks'
import { resolveCommandOnLocalPath } from '../../command-path/command-path-resolver'
import * as z from 'zod'

const slots = new PrioritySemaphore(3)

export class LarkCliError extends Error {
  constructor(readonly reason: LarkError) {
    super(reason)
  }
}

const failure = lazyZodSchema(() =>
  z.object({
    error: z.object({ type: z.string(), code: z.number().optional() })
  })
)

function classify(stderr: string): LarkError {
  try {
    const { error } = failure.parse(JSON.parse(stderr))
    if (error.type === 'authentication' || error.type === 'auth') {
      return 'login'
    }
    if (error.type === 'authorization' || error.code === 403 || error.code === 1470403) {
      return 'permission'
    }
    if (error.type === 'not_found' || error.code === 404 || error.code === 1470404) {
      return 'not-found'
    }
  } catch {
    // CLI diagnostics can contain user data or authorization links. Never forward them.
  }
  return 'failed'
}

export async function runLarkCli(args: string[], input?: string): Promise<unknown> {
  const release = await slots.acquire(0)
  try {
    const program = await resolveCommandOnLocalPath('lark-cli')
    if (!program) {
      throw new LarkCliError('missing-cli')
    }
    const result = await runProcess({
      program,
      args,
      input,
      timeoutMs: 20000,
      maxOutputBytes: 4 * 1024 * 1024,
      killOnOutputLimit: true,
      env: {
        ...process.env,
        LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
        LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1'
      }
    })
    if (result.timedOut || result.outputTruncated) {
      throw new LarkCliError('failed')
    }
    if (result.code !== 0) {
      throw new LarkCliError(classify(result.stderr))
    }
    return JSON.parse(result.stdout)
  } finally {
    release()
  }
}

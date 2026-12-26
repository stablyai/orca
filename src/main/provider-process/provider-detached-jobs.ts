import { runProcess } from '@orca/process-host'
import { resolveProviderExecPath } from './provider-exec-path'

/** Longest a job holds off an automatic close, from its own start: a forgotten dev server looks the same. */
export const DETACHED_JOB_HOLD_MS = 24 * 60 * 60 * 1000
const READ_TIMEOUT_MS = 5_000
/** The helper's EXIT_USAGE. */
const PROVIDER_EXEC_USAGE_EXIT = 64

/** `running` holds off an automatic close; `unknown` (a failed read) asks again later. */
export type ProviderDetachedJobs = 'none' | 'running' | 'unknown'

/** Whether stopping this agent would end a job its tools left running on its own (nohup, setsid). */
export async function readProviderDetachedJobs(
  agentPid: number | undefined,
  executable?: string
): Promise<ProviderDetachedJobs> {
  if (agentPid === undefined || process.platform === 'win32') {
    return 'none'
  }
  try {
    const result = await runProcess({
      program: executable ?? resolveProviderExecPath(),
      args: ['--newest-detached-job', String(agentPid)],
      timeoutMs: READ_TIMEOUT_MS,
      maxOutputBytes: 32
    })
    // An older helper can't answer, so its agents close as they did before.
    if (result.stdout === 'none\n' || result.code === PROVIDER_EXEC_USAGE_EXIT) {
      return 'none'
    }
    const seconds = /^(\d+)\n$/.exec(result.stdout)?.[1]
    if (result.code !== 0 || seconds === undefined) {
      return 'unknown'
    }
    return Number(seconds) * 1000 < DETACHED_JOB_HOLD_MS ? 'running' : 'none'
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? 'none' : 'unknown'
  }
}

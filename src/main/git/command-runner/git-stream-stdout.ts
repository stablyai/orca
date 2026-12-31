import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { withGitSpan } from '../../observability/instrumentation'
import { createAbortError } from './process-capture/abort-error'
import { waitForSpawnWorkerReady } from './process-capture/strict-posix-worker-run'
import { workerDisabled } from '../../worker-thread-child-process/worker-thread-child-process'
import { pendingWslDriveCheckoutGitRouting } from './host-routing/wsl-drive-checkout-git-routing'
import type { ResolvedCommand } from './host-routing/wsl-command-resolution'
import {
  DEFAULT_GIT_MAX_BUFFER,
  type GitExecOptions,
  type GitStreamOptions,
  type GitStreamResult
} from './git-exec-options'

import {
  pendingWslDirectGitReadEnvironment,
  directWslGitExitCode,
  disableDirectWslGitAfterSuccessfulFallback,
  invalidateMissingDirectWslGit,
  resolveGitCommandAsync,
  resolveGitCommandWithoutProbeAsync
} from './host-routing/git-command-resolution'
import { prepareWindowsHostGitEnvironment } from './host-routing/windows-host-git-environment'
import { gitOptionalLocksDisabledEnv } from './git-environment/git-process-env'
import { runGitStreamChild } from './git-stream-child-run'
import { acquireGitAdmission, releaseGitAdmissionAfter } from './admission/git-subprocess-admission'
import {
  GitCommandTimeoutError,
  gitCommandTimeoutMs
} from '#shared/git/commands/git-command-timeout'
import { classifyGitCommand } from '#shared/git/commands/git-command-classification'
import { routeLocalGitOptions, runAdmittedWslGit } from './host-routing/local-git-runtime-route'
import { gitRunsIn } from './host-routing/git-runs-in'

export type { GitStreamResult, GitStreamOptions } from './git-exec-options'

/** Stream bounded stdout so large repositories cannot overflow V8 and parsers can stop early. */
export async function gitStreamStdout(
  args: string[],
  callerOptions: GitStreamOptions
): Promise<GitStreamResult> {
  const options = routeLocalGitOptions(callerOptions)
  const maxBuffer = options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER
  const timeoutMs = gitCommandTimeoutMs(args, options.timeoutMs, options.timeoutMsForTest)
  return runAdmittedWslGit(options, () => streamInSpan(args, options, maxBuffer, timeoutMs))
}

function streamInSpan(
  args: string[],
  options: GitStreamOptions,
  maxBuffer: number,
  timeoutMs: number | undefined
): Promise<GitStreamResult> {
  const meta = { args, cwd: options.cwd, admissionTier: options.admissionTier }
  return withGitSpan(meta, async (span) => {
    const disableOptionalLocks =
      options.optionalLocksDisabled ?? classifyGitCommand(args) === 'read'
    const { gitOptions, resolved } = await resolveStreamCommand(args, options, disableOptionalLocks)
    const grant = await acquireGitAdmission({
      args,
      cwd: options.cwd,
      wslDistro: options.wslDistro,
      tier: options.admissionTier,
      signal: options.signal
    })
    span?.setAttribute('git.queue_wait_ms', grant.queueWaitMs)
    span?.setAttribute('git.runs_in', gitRunsIn(resolved))
    const lastChild: { terminated: Promise<void> | null } = { terminated: null }
    try {
      const remainingMs = mustWaitForSpawnWorker()
        ? await deadlineAfterSpawnWorker(timeoutMs, options.signal)
        : timeoutMs
      const stream = (command: ResolvedCommand): Promise<GitStreamResult> =>
        runGitStreamChild(command, {
          args,
          options,
          env: gitOptions.env,
          disableOptionalLocks,
          maxBuffer,
          timeoutMs,
          remainingMs,
          onStarted: (terminated) => {
            lastChild.terminated = terminated
          }
        })
      try {
        return await stream(resolved)
      } catch (error) {
        if (!directWslGitFailedBeforeStdout(error, resolved) || options.signal?.aborted) {
          throw error
        }
        await lastChild.terminated
        const wasMissing = invalidateMissingDirectWslGit(error, resolved)
        const viaShell = await resolveGitCommandWithoutProbeAsync(args, gitOptions)
        const result = await stream(viaShell)
        disableDirectWslGitAfterSuccessfulFallback(wasMissing, viaShell)
        return result
      }
    } finally {
      releaseGitAdmissionAfter(lastChild.terminated, grant)
      if (options.terminationBarrier && lastChild.terminated) {
        await lastChild.terminated
      }
    }
  })
}

/** Which program runs these arguments, and the options it was resolved with. */
async function resolveStreamCommand(
  args: string[],
  options: GitStreamOptions,
  disableOptionalLocks: boolean
): Promise<{ gitOptions: GitExecOptions; resolved: ResolvedCommand }> {
  const checkoutRoutingReady = pendingWslDriveCheckoutGitRouting(args, options)
  if (checkoutRoutingReady) {
    await checkoutRoutingReady
  }
  // WSL command resolution forwards GIT_OPTIONAL_LOCKS from gitOptions.env into the guest command.
  const env =
    disableOptionalLocks && (options.wslDistro || isWslUncPath(options.cwd))
      ? gitOptionalLocksDisabledEnv(options.env)
      : options.env
  const gitOptions: GitExecOptions = {
    cwd: options.cwd,
    ...(env ? { env } : {}),
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
    ...(options.preferWslDirectGit ? { preferWslDirectGit: true } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {}),
    ...(options.useConfiguredFsmonitor ? { useConfiguredFsmonitor: true } : {})
  }
  const readEnvironmentReady = pendingWslDirectGitReadEnvironment(args, gitOptions)
  if (readEnvironmentReady) {
    await readEnvironmentReady
  }
  const resolved = await resolveGitCommandAsync(args, gitOptions)
  const hostEnvironmentReady = prepareWindowsHostGitEnvironment(
    resolved,
    gitOptions.env,
    options.signal
  )
  if (!hostEnvironmentReady) {
    return { gitOptions, resolved }
  }
  gitOptions.env = await hostEnvironmentReady
  return { gitOptions, resolved: await resolveGitCommandAsync(args, gitOptions) }
}

const mustWaitForSpawnWorker = (): boolean => process.platform === 'darwin' && !workerDisabled()

/** Waits for the worker that starts Git; returns what is left of the deadline. */
async function deadlineAfterSpawnWorker(
  timeoutMs: number | undefined,
  signal: AbortSignal | undefined
): Promise<number | undefined> {
  const budgetMs = timeoutMs !== undefined && timeoutMs > 0 ? timeoutMs : null
  const startedAt = performance.now()
  const readiness = await waitForSpawnWorkerReady(budgetMs, signal)
  if (readiness === 'aborted' || signal?.aborted) {
    throw createAbortError()
  }
  if (budgetMs === null) {
    return timeoutMs
  }
  const remainingMs = budgetMs - (performance.now() - startedAt)
  if (readiness === 'timed-out' || remainingMs <= 0) {
    throw new GitCommandTimeoutError(budgetMs)
  }
  return remainingMs
}

/** Only a failure before any stdout may run again through the shell: the parser cannot take output back. */
function directWslGitFailedBeforeStdout(error: unknown, resolved: ResolvedCommand): boolean {
  const stdoutBytes =
    error && typeof error === 'object' ? (error as { stdoutBytes?: unknown }).stdoutBytes : null
  return stdoutBytes === 0 && directWslGitExitCode(error, resolved) !== null
}

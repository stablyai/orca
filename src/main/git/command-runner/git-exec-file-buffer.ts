import { withGitSpan } from '../../observability/instrumentation'
import { pendingWslDriveCheckoutGitRouting } from './host-routing/wsl-drive-checkout-git-routing'
import type { GitBufferExecOptions } from './git-exec-options'
import { execFileCapture } from './process-capture/exec-file-capture'
import {
  invalidateMissingWindowsHostGit,
  pendingWslDirectGitReadEnvironment,
  resolveGitCommand,
  resolveWindowsHostGitAsync
} from './host-routing/git-command-resolution'
import { prepareWindowsHostGitEnvironment } from './host-routing/windows-host-git-environment'
import { baseGitProcessEnv } from './git-environment/git-process-env'
import { acquireGitAdmission, releaseGitAdmissionAfter } from './admission/git-subprocess-admission'
import {
  GitCommandTimeoutError,
  gitCommandTimeoutMs
} from '../../../shared/git/commands/git-command-timeout'
import { readCapturedGitBuffer } from './process-capture/captured-git-output'
import { runUnlessGitCwdKnownMissing } from './host-routing/missing-git-spawn-cwd'
import { routeLocalGitOptions, runAdmittedWslGit } from './host-routing/local-git-runtime-route'
import { classifyGitCommand } from '../../../shared/git/commands/git-command-classification'
import { throwIfWslStopTripped } from '../../wsl/filesystem/wsl-stop-tripwire-scope'
import { gitRunsIn } from './host-routing/git-runs-in'

async function gitExecFileAsyncBufferInSpan(
  args: string[],
  options: GitBufferExecOptions
): Promise<{ stdout: Buffer }> {
  const meta = { args, cwd: options.cwd, admissionTier: options.admissionTier }
  return withGitSpan(meta, async (span) => {
    const checkoutRoutingReady = pendingWslDriveCheckoutGitRouting(args, options)
    if (checkoutRoutingReady) {
      await checkoutRoutingReady
    }
    const readEnvironmentReady = pendingWslDirectGitReadEnvironment(args, options)
    if (readEnvironmentReady) {
      await readEnvironmentReady
    }
    // Fence fallback login-shell output so rc banners cannot become raw blob content.
    const hostPathBeforeEnvReady =
      process.platform === 'win32' ? (process.env.Path ?? process.env.PATH) : undefined
    const hostGit = await resolveWindowsHostGitAsync({
      cwd: options.cwd,
      wslDistro: options.wslDistro,
      env: options.env,
      signal: options.signal
    })
    let resolved = resolveGitCommand(args, { ...options, ...hostGit }, false, true)
    const environmentReady = prepareWindowsHostGitEnvironment(resolved, undefined, options.signal)
    if (environmentReady) {
      await environmentReady
      if (
        process.platform === 'win32' &&
        (process.env.Path ?? process.env.PATH) !== hostPathBeforeEnvReady
      ) {
        // Re-resolve after the host environment refreshed PATH; the first binary may predate it.
        const updatedHostGit = await resolveWindowsHostGitAsync({
          cwd: options.cwd,
          wslDistro: options.wslDistro,
          env: options.env,
          signal: options.signal
        })
        resolved = resolveGitCommand(args, { ...options, ...updatedHostGit }, false, true)
      }
    }
    const grant = await acquireGitAdmission({
      args,
      cwd: options.cwd,
      wslDistro: options.wslDistro,
      tier: options.admissionTier,
      signal: options.signal
    })
    span?.setAttribute('git.queue_wait_ms', grant.queueWaitMs)
    span?.setAttribute('git.runs_in', gitRunsIn(resolved))
    const timeoutMs = gitCommandTimeoutMs(args, options.timeout, options.timeoutMsForTest)
    let termination: Promise<void> | null = null
    try {
      // Before `termination` exists: a refused exec starts no child, so the grant frees now.
      throwIfWslStopTripped()
      let reportTerminated: () => void = () => {}
      termination = new Promise<void>((resolve) => {
        reportTerminated = resolve
      })
      const { stdout } = await execFileCapture(resolved.binary, resolved.args, {
        cwd: resolved.cwd,
        ownedPosixGroup: process.platform !== 'win32' && !resolved.wsl,
        encoding: 'buffer',
        signal: options.signal,
        stdin: options.stdin,
        maxBuffer: options.maxBuffer,
        timeout: timeoutMs,
        env: baseGitProcessEnv(options.env),
        admissionTier: options.admissionTier,
        onChildTerminated: reportTerminated,
        // A buffered read holds only admission, so a lost worker ends it.
        workerLossEndsLifetime: true,
        boundOutputAfterExit: process.platform === 'win32' && classifyGitCommand(args) === 'read',
        ...(timeoutMs === undefined
          ? {}
          : { createTimeoutError: () => new GitCommandTimeoutError(timeoutMs) })
      }).catch((error: unknown) => {
        invalidateMissingWindowsHostGit(error, resolved, options.env)
        throw error
      })
      if (!Buffer.isBuffer(stdout)) {
        throw new Error('Git buffer capture returned text instead of bytes')
      }
      return { stdout: readCapturedGitBuffer(stdout, resolved) }
    } finally {
      releaseGitAdmissionAfter(termination, grant)
    }
  })
}

export function gitExecFileAsyncBuffer(
  args: string[],
  callerOptions: GitBufferExecOptions
): Promise<{ stdout: Buffer }> {
  const options = routeLocalGitOptions(callerOptions)
  return runAdmittedWslGit(options, () =>
    runUnlessGitCwdKnownMissing(options, () => gitExecFileAsyncBufferInSpan(args, options))
  )
}

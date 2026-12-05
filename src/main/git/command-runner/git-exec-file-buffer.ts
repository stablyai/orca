import { withGitSpan } from '../../observability/instrumentation'
import { pendingWslDriveCheckoutGitRouting } from './host-routing/wsl-drive-checkout-git-routing'
import type { GitBufferExecOptions } from './git-exec-options'
import { execFileCapture, execFileCaptureToTermination } from './process-capture/exec-file-capture'
import {
  pendingWslDirectGitReadEnvironment,
  resolveGitCommand
} from './host-routing/git-command-resolution'
import { prepareWindowsHostGitEnvironment } from './host-routing/windows-host-git-environment'
import { untranslatedGitOutputEnv } from './git-environment/git-process-env'
import { buildNetworkSshPolicyEnv } from './git-environment/git-ssh-policy-env'
import { acquireGitAdmission, releaseGitAdmissionAfter } from './admission/git-subprocess-admission'
import {
  GitCommandTimeoutError,
  gitCommandTimeoutMs
} from '../../../shared/git/commands/git-command-timeout'
import { readCapturedGitBuffer } from './process-capture/captured-git-output'
import { runUnlessGitCwdKnownMissing } from './host-routing/missing-git-spawn-cwd'
import { routeLocalGitOptions, runAdmittedWslGit } from './host-routing/local-git-runtime-route'
import { gitRunsIn } from './host-routing/git-runs-in'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'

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
    let resolved = resolveGitCommand(args, options, false, true)
    const environmentReady = prepareWindowsHostGitEnvironment(resolved, undefined, options.signal)
    if (environmentReady) {
      await environmentReady
    }
    resolved = resolveGitCommand(args, options, false, true)
    const env = options.useConfiguredSshCommandForNetwork
      ? (await buildNetworkSshPolicyEnv(options, args)).env
      : untranslatedGitOutputEnv(options.env)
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
      let reportTerminated: () => void = () => {}
      termination = new Promise<void>((resolve) => {
        reportTerminated = resolve
      })
      const captureOptions = {
        cwd: resolved.cwd,
        ownedPosixGroup: process.platform !== 'win32' && !resolved.wsl,
        encoding: 'buffer' as const,
        signal: options.signal,
        stdin: options.stdin,
        maxBuffer: options.maxBuffer,
        timeout: timeoutMs,
        env,
        admissionTier: options.admissionTier,
        onChildTerminated: reportTerminated,
        // A buffered read holds only admission, so a lost worker ends it.
        workerLossEndsLifetime: true,
        ...(timeoutMs === undefined
          ? {}
          : { createTimeoutError: () => new GitCommandTimeoutError(timeoutMs) })
      }
      const { stdout } = await (options.terminationBarrier
        ? execFileCaptureToTermination(
            resolved.binary,
            resolved.args,
            { ...captureOptions, killOnOutputLimit: true },
            resolved.termination
          )
        : execFileCapture(resolved.binary, resolved.args, captureOptions))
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
  const routedOptions = routeLocalGitOptions(callerOptions)
  // Smudge needs the owning WSL login environment for its SSH agent and proxy.
  const wslDistro =
    routedOptions.useConfiguredSshCommandForNetwork &&
    wslDistroForCommand(routedOptions.cwd, routedOptions.wslDistro)
  const options = wslDistro ? { ...routedOptions, wslDistro } : routedOptions
  return runAdmittedWslGit(options, () =>
    runUnlessGitCwdKnownMissing(options, () => gitExecFileAsyncBufferInSpan(args, options))
  )
}

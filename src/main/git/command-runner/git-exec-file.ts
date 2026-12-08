import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { withGitSpan } from '../../observability/instrumentation'
import {
  resolveGitFetchHeadCommand,
  runWithGitFetchHeadLock
} from '../../../shared/git/fetch/git-fetch-head-lock'
import { retryGitFetchRefRace } from '../../../shared/git/fetch/git-fetch-ref-race'
import { pendingWslDriveCheckoutGitRouting } from './host-routing/wsl-drive-checkout-git-routing'
import type { ResolvedCommand } from './host-routing/wsl-command-resolution'
import { annotateWslHostFailure, isTransientWslFailure } from './host-routing/wsl-host-failure'
import type { GitExecOptions } from './git-exec-options'
import { execFileCapture, execFileCaptureToTermination } from './process-capture/exec-file-capture'
import {
  pendingWslDirectGitReadEnvironment,
  directWslGitExitCode,
  isQuietGitControlFlowExit,
  disableDirectWslGitAfterSuccessfulFallback,
  invalidateMissingDirectWslGit,
  resolveGitCommand
} from './host-routing/git-command-resolution'
import { prepareWindowsHostGitEnvironment } from './host-routing/windows-host-git-environment'
import { buildNetworkSshPolicyEnv } from './git-environment/git-ssh-policy-env'
import {
  gitOptionalLocksDisabledEnv,
  nonInteractiveGitEnv,
  type GitEnvRecipe
} from './git-environment/git-process-env'
import { acquireGitAdmission, releaseGitAdmissionAfter } from './admission/git-subprocess-admission'
import {
  GitCommandTimeoutError,
  gitCommandTimeoutMs
} from '../../../shared/git/commands/git-command-timeout'
import {
  classifyGitCommand,
  findGitSubcommandIndex
} from '../../../shared/git/commands/git-command-classification'
import { createAbortError } from './process-capture/abort-error'
import {
  readCapturedGitString,
  withCapturedErrorStdout
} from './process-capture/captured-git-output'
import { runUnlessGitCwdKnownMissing } from './host-routing/missing-git-spawn-cwd'
import { trackGitWorktreeMutation } from './git-worktree-mutation-state'
import { trackGitRefMutation } from './git-ref-mutation-state'
import { routeLocalGitOptions, runAdmittedWslGit } from './host-routing/local-git-runtime-route'
import { throwIfWslStopTripped } from '../../wsl/filesystem/wsl-stop-tripwire-scope'
import { gitRunsIn } from './host-routing/git-runs-in'
import { withSettingsProxyEnv } from '../../network/configured-proxy-child-env'
import { gitProxyBypassConfigArgs } from './git-environment/git-proxy-bypass-args'

async function gitExecFileAsyncUnlocked(
  args: string[],
  options: GitExecOptions,
  terminationState: { current: Promise<void> | null }
): Promise<{ stdout: string; stderr: string }> {
  // Trace caller intent rather than the resolved binary so WSL and native commands group together.
  return withGitSpan(
    { args, cwd: options.cwd, admissionTier: options.admissionTier },
    async (span) => {
      const network = classifyGitCommand(args) === 'network'
      if (options.onStderr && options.terminationBarrier) {
        throw new Error('onStderr is not supported with terminationBarrier.')
      }
      if (options.allowTruncatedOutput && !options.terminationBarrier) {
        throw new Error('allowTruncatedOutput requires terminationBarrier.')
      }
      const checkoutRoutingReady = pendingWslDriveCheckoutGitRouting(args, options)
      if (checkoutRoutingReady) {
        await checkoutRoutingReady
      }
      const readEnvironmentReady = pendingWslDirectGitReadEnvironment(args, options)
      if (readEnvironmentReady) {
        await readEnvironmentReady
      }
      const commandClass = classifyGitCommand(args)
      const readOnly = commandClass === 'read'
      const disableOptionalLocks = options.optionalLocksDisabled ?? readOnly
      // Buffered reads always fence login rc output; only streaming (gitStreamStdout) must stay unfenced.
      // WSL command resolution forwards GIT_OPTIONAL_LOCKS from options.env into the guest command.
      let effectiveOptions =
        disableOptionalLocks && (options.wslDistro || isWslUncPath(options.cwd))
          ? { ...options, env: gitOptionalLocksDisabledEnv(options.env) }
          : options
      const hostPathBeforeEnvReady =
        process.platform === 'win32' ? (process.env.Path ?? process.env.PATH) : undefined
      let resolved = resolveGitCommand(args, effectiveOptions, false, true)
      const environmentReady = prepareWindowsHostGitEnvironment(
        resolved,
        effectiveOptions.env,
        options.signal
      )
      if (environmentReady) {
        const env = await environmentReady
        const envChanged = env !== effectiveOptions.env
        const hostPathChanged =
          process.platform === 'win32' &&
          (process.env.Path ?? process.env.PATH) !== hostPathBeforeEnvReady
        if (envChanged) {
          effectiveOptions = { ...effectiveOptions, env }
        }
        if (envChanged || hostPathChanged) {
          resolved = resolveGitCommand(args, effectiveOptions, false, true)
        }
      }
      // A WSL guest cannot reach this computer's proxy; it uses the distro's own settings.
      if (classifyGitCommand(args) === 'network' && !resolved.wsl) {
        const env = withSettingsProxyEnv(effectiveOptions.env)
        if (env !== effectiveOptions.env) {
          effectiveOptions = { ...effectiveOptions, env }
        }
      }
      const proxyBypassArgs =
        classifyGitCommand(args) === 'network' && !resolved.wsl ? gitProxyBypassConfigArgs() : []
      const spawnCommand = proxyBypassArgs.length
        ? { ...resolved, args: [...proxyBypassArgs, ...resolved.args] }
        : resolved
      const isNetworkCommand =
        effectiveOptions.useConfiguredSshCommandForNetwork || commandClass === 'network'
      const policy: {
        env?: NodeJS.ProcessEnv
        gitEnvRecipe?: GitEnvRecipe
        mode: Awaited<ReturnType<typeof buildNetworkSshPolicyEnv>>['mode']
      } = isNetworkCommand
        ? await buildNetworkSshPolicyEnv(effectiveOptions, args).then((networkPolicy) =>
            disableOptionalLocks
              ? { ...networkPolicy, env: gitOptionalLocksDisabledEnv(networkPolicy.env) }
              : networkPolicy
          )
        : effectiveOptions.env === undefined
          ? {
              gitEnvRecipe: {
                nonInteractive: true,
                ...(disableOptionalLocks ? { optionalLocksDisabled: true } : {})
              },
              mode: 'default'
            }
          : {
              env: disableOptionalLocks
                ? gitOptionalLocksDisabledEnv(nonInteractiveGitEnv(effectiveOptions.env))
                : nonInteractiveGitEnv(effectiveOptions.env),
              mode: 'default'
            }
      const grant = options.admissionExempt
        ? { queueWaitMs: 0, release: () => {} }
        : await acquireGitAdmission({
            args,
            cwd: options.cwd,
            wslDistro: options.wslDistro,
            tier: options.admissionTier,
            admissionClass: options.admissionClass,
            signal: options.admissionSignal ?? options.signal
          })
      span?.setAttribute('git.queue_wait_ms', grant.queueWaitMs)
      // Which Git ran: a project's runtime can route it into a distro whatever its cwd.
      span?.setAttribute('git.runs_in', gitRunsIn(resolved))
      const timeoutMs = gitCommandTimeoutMs(args, options.timeout, options.timeoutMsForTest)
      // ls-remote is network but writes nothing, so like a read it holds no fence past its worker.
      const holdsNoFence = readOnly || args[findGitSubcommandIndex(args)] === 'ls-remote'
      // Set once a child's worker is lost: its permit is back in the pool, so nothing may replay on it.
      let workerLost = false
      const capture = (
        command: ResolvedCommand
      ): Promise<{ stdout: string | Buffer; stderr: string | Buffer }> => {
        throwIfWslStopTripped()
        options.observeGitRuntime?.(gitRunsIn(command).toLowerCase())
        let reportTerminated: () => void = () => {}
        terminationState.current = new Promise<void>((resolve) => {
          reportTerminated = resolve
        })
        options.observeChildTermination?.(terminationState.current, !readOnly)
        let reportTreeVerified: (() => void) | undefined
        if (options.observeTreeTermination) {
          const tree = Promise.withResolvers<void>()
          reportTreeVerified = tree.resolve
          options.observeTreeTermination(tree.promise)
        }
        const captureOptions = {
          cwd: command.cwd,
          ownedPosixGroup: process.platform !== 'win32' && !command.wsl,
          encoding: (options.encoding ?? 'utf-8') as BufferEncoding,
          maxBuffer: options.maxBuffer,
          timeout: timeoutMs,
          stdin: options.stdin,
          ...(policy.env !== undefined ? { env: policy.env } : {}),
          ...(policy.gitEnvRecipe ? { gitEnvRecipe: policy.gitEnvRecipe } : {}),
          signal: options.signal,
          terminationBarrier: options.terminationBarrier,
          admissionTier: options.admissionTier,
          spawnOnWorkerThread: options.spawnOnWorkerThread,
          ...(options.canStart && { canStart: options.canStart }),
          onChildTerminated: reportTerminated,
          onWorkerLost: () => {
            workerLost = true
            if (!holdsNoFence) {
              grant.release()
            }
          },
          workerLossEndsLifetime: holdsNoFence,
          boundOutputAfterExit: holdsNoFence,
          ...(options.onStderr && { onStderr: options.onStderr }),
          ...(timeoutMs !== undefined &&
            !options.noTimeout && {
              createTimeoutError: () => new GitCommandTimeoutError(timeoutMs)
            })
        }
        const captured = options.terminationBarrier
          ? execFileCaptureToTermination(
              command.binary,
              command.args,
              {
                ...captureOptions,
                timeout: options.noTimeout ? null : timeoutMs,
                allowTruncatedOutput: options.allowTruncatedOutput,
                onTreeTerminationVerified: reportTreeVerified
              },
              command.termination
            )
          : execFileCapture(command.binary, command.args, captureOptions)
        // Add a cause when a dead WSL distro returns empty stderr.
        return captured.catch((error: unknown) => {
          throw withCapturedErrorStdout(annotateWslHostFailure(error, command), command)
        })
      }
      const runCapturedCommand = async (): Promise<{ stdout: string; stderr: string }> => {
        let result: { stdout: string | Buffer; stderr: string | Buffer }
        try {
          result = await capture(spawnCommand)
        } catch (error) {
          if (
            directWslGitExitCode(error, resolved) !== null &&
            // A WSL service failure says nothing about the direct git environment.
            !isTransientWslFailure(error) &&
            !isQuietGitControlFlowExit(error) &&
            !options.signal?.aborted
          ) {
            await terminationState.current
            const wasMissing = invalidateMissingDirectWslGit(error, resolved)
            if (options.canStart?.() === false || (await options.beforeStart?.()) === false) {
              throw createAbortError()
            }
            const fallback = resolveGitCommand(args, effectiveOptions, true, true)
            result = await capture(
              proxyBypassArgs.length
                ? { ...fallback, args: [...proxyBypassArgs, ...fallback.args] }
                : fallback
            )
            // Why: matching failures can be normal Git control flow; only a successful login retry proves the direct environment was insufficient.
            disableDirectWslGitAfterSuccessfulFallback(wasMissing, resolved)
            const { stdout, stderr } = result
            return {
              stdout: readCapturedGitString(stdout as string, fallback),
              stderr: stderr as string
            }
          }
          if (options.useConfiguredSshCommandForNetwork && error && typeof error === 'object') {
            Object.assign(error, { gitSshPolicyMode: policy.mode })
          }
          throw error
        }
        const { stdout, stderr } = result
        return {
          stdout: readCapturedGitString(stdout as string, resolved),
          stderr: stderr as string
        }
      }
      try {
        options.admissionSignal?.throwIfAborted()
        if (options.canStart?.() === false || (await options.beforeStart?.()) === false) {
          throw createAbortError()
        }
        return await runCapturedCommand()
      } catch (error) {
        if (workerLost) {
          throw error
        }
        return await retryGitFetchRefRace(
          args,
          error,
          runCapturedCommand,
          () => terminationState.current,
          options.signal,
          // A replay after a lost worker would run on a permit already returned.
          () => !workerLost && options.canStart?.() !== false
        )
      } finally {
        releaseGitAdmissionAfter(terminationState.current, grant)
      }
    }
  )
}

export function gitExecFileAsync(args: string[], callerOptions: GitExecOptions) {
  const options = routeLocalGitOptions(callerOptions)
  const releaseMutation = trackGitWorktreeMutation(args, options)
  const releaseRefMutation = trackGitRefMutation(args, options.stdin)
  const terminationState: { current: Promise<void> | null } = { current: null }
  const command = resolveGitFetchHeadCommand(args, options.cwd)
  // Missing folders start no child and must not record a git.exec span.
  const result = runAdmittedWslGit(options, () =>
    runUnlessGitCwdKnownMissing(options, () =>
      command.needsLock
        ? runWithGitFetchHeadLock(
            command.cwd,
            options.signal,
            () => gitExecFileAsyncUnlocked(args, options, terminationState),
            command.gitDir,
            process.platform === 'win32' ? () => terminationState.current : undefined
          )
        : gitExecFileAsyncUnlocked(args, options, terminationState)
    )
  )
  return result.finally(() => {
    // A timed-out caller can settle before its child exits.
    if (terminationState.current) {
      void terminationState.current.then(releaseMutation)
      void terminationState.current.then(releaseRefMutation)
    } else {
      releaseMutation()
      releaseRefMutation()
    }
  })
}

export { gitExecFileAsyncBuffer } from './git-exec-file-buffer'

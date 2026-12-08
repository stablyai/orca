import type { SpawnOptions } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { withGitSpan } from '../../observability/instrumentation'
import { createAbortError } from './process-capture/abort-error'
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
  resolveGitCommand,
  resolveGitCommandWithoutProbe
} from './host-routing/git-command-resolution'
import { prepareWindowsHostGitEnvironment } from './host-routing/windows-host-git-environment'
import {
  gitOptionalLocksDisabledEnv,
  nonInteractiveGitEnv,
  type GitEnvRecipe
} from './git-environment/git-process-env'
import { attachGitStreamChildTermination, spawnGitStreamChild } from './git-stream-child-spawn'
import { acquireGitAdmission } from './admission/git-subprocess-admission'
import {
  GitCommandTimeoutError,
  gitCommandTimeoutMs
} from '../../../shared/git/commands/git-command-timeout'
import { classifyGitCommand } from '../../../shared/git/commands/git-command-classification'
import { routeLocalGitOptions, runAdmittedWslGit } from './host-routing/local-git-runtime-route'
import { throwIfWslStopTripped } from '../../wsl/filesystem/wsl-stop-tripwire-scope'
import { gitRunsIn } from './host-routing/git-runs-in'
import { classifyGitCommand } from '../../../shared/git/commands/git-command-classification'
import { withSettingsProxyEnv } from '../../network/configured-proxy-child-env'
import { gitProxyBypassConfigArgs } from './git-environment/git-proxy-bypass-args'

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
    const checkoutRoutingReady = pendingWslDriveCheckoutGitRouting(args, options)
    if (checkoutRoutingReady) {
      await checkoutRoutingReady
    }
    const disableOptionalLocks =
      options.optionalLocksDisabled ?? classifyGitCommand(args) === 'read'
    // WSL command resolution forwards GIT_OPTIONAL_LOCKS from gitOptions.env into the guest command.
    const initialEnv =
      disableOptionalLocks && (options.wslDistro || isWslUncPath(options.cwd))
        ? gitOptionalLocksDisabledEnv(options.env)
        : options.env
    const gitOptions: GitExecOptions = {
      cwd: options.cwd,
      ...(initialEnv ? { env: initialEnv } : {}),
      ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
      ...(options.preferWslDirectGit ? { preferWslDirectGit: true } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.admissionTier ? { admissionTier: options.admissionTier } : {})
    }
    const readEnvironmentReady = pendingWslDirectGitReadEnvironment(args, gitOptions)
    if (readEnvironmentReady) {
      await readEnvironmentReady
    }
    let resolved = resolveGitCommand(args, gitOptions)
    const environmentReady = prepareWindowsHostGitEnvironment(
      resolved,
      gitOptions.env,
      options.signal
    )
    if (environmentReady) {
      gitOptions.env = await environmentReady
    }
    resolved = resolveGitCommand(args, gitOptions)
    const network = classifyGitCommand(args) === 'network'
    // A WSL guest cannot reach this computer's proxy; it uses the distro's own settings.
    if (network && !resolved.wsl) {
      gitOptions.env = withSettingsProxyEnv(gitOptions.env)
    }
    const proxyBypassArgs = network && !resolved.wsl ? gitProxyBypassConfigArgs() : []
    if (proxyBypassArgs.length > 0) {
      resolved = { ...resolved, args: [...proxyBypassArgs, ...resolved.args] }
    }
    const spawnArgs = proxyBypassArgs.length > 0 ? [...proxyBypassArgs, ...args] : args
    const grant = await acquireGitAdmission({
      args,
      cwd: options.cwd,
      wslDistro: options.wslDistro,
      tier: options.admissionTier,
      signal: options.signal
    })
    span?.setAttribute('git.queue_wait_ms', grant.queueWaitMs)
    span?.setAttribute('git.runs_in', gitRunsIn(resolved))
    const terminationState: { current: Promise<void> | null } = { current: null }
    const stream = (command: ResolvedCommand): Promise<GitStreamResult> =>
      new Promise<GitStreamResult>((resolve, reject) => {
        if (options.signal?.aborted) {
          reject(createAbortError())
          return
        }
        const stdio: SpawnOptions['stdio'] = ['ignore', 'pipe', 'pipe']
        const gitEnvRecipe: GitEnvRecipe | undefined =
          gitOptions.env === undefined
            ? {
                nonInteractive: true,
                ...(disableOptionalLocks ? { optionalLocksDisabled: true } : {})
              }
            : undefined
        const env =
          gitOptions.env === undefined
            ? undefined
            : disableOptionalLocks
              ? gitOptionalLocksDisabledEnv(nonInteractiveGitEnv(gitOptions.env))
              : nonInteractiveGitEnv(gitOptions.env)
        const spawnOptions = {
          ...(gitOptions.admissionTier ? { admissionTier: gitOptions.admissionTier } : {}),
          cwd: options.cwd,
          ...(env !== undefined ? { env } : {}),
          ...(gitEnvRecipe ? { gitEnvRecipe } : {}),
          stdio,
          wslDistro: options.wslDistro,
          windowsHide: true
        }
        try {
          throwIfWslStopTripped()
        } catch (error) {
          reject(error)
          return
        }
        const spawned = spawnGitStreamChild(command, spawnArgs, spawnOptions)
        const { child } = spawned
        let stopping = false
        const lifecycle = attachGitStreamChildTermination(spawned, () => stopping)
        terminationState.current = lifecycle.terminated

        // Retain an error observer after parser cleanup, including failed-spawn races.
        child.on('error', () => {})
        child.stdout?.on('error', () => {})
        child.stderr?.on('error', () => {})
        const stopChild = (): void => {
          if (stopping) {
            return
          }
          stopping = true
          lifecycle.stop()
        }

        let settled = false
        let timeoutTimer: ReturnType<typeof setTimeout> | null = null
        let stoppedEarly = false
        let stdoutBytes = 0
        let stderr = ''
        let stderrBytes = 0
        // Decode across chunk boundaries to preserve split UTF-8 characters.
        const stdoutDecoder = new StringDecoder('utf8')
        const stderrDecoder = new StringDecoder('utf8')

        const cleanup = (): void => {
          if (timeoutTimer) {
            clearTimeout(timeoutTimer)
            timeoutTimer = null
          }
          child.stdout?.off('data', onStdoutData)
          child.stderr?.off('data', onStderrData)
          if ('discardOutput' in child) {
            child.discardOutput()
          }
          child.off('error', onError)
          child.off('close', onClose)
          options.signal?.removeEventListener('abort', onAbort)
          stdoutDecoder.end()
          stderrDecoder.end()
        }
        const finish = (error: Error | null): void => {
          if (settled) {
            return
          }
          settled = true
          cleanup()
          if (error) {
            reject(Object.assign(error, { stderr, stdoutBytes }))
            return
          }
          resolve({ stoppedEarly })
        }

        function onStdoutData(chunk: Buffer): void {
          stdoutBytes += chunk.byteLength
          if (stdoutBytes > maxBuffer) {
            stopChild()
            finish(new Error('git stdout exceeded maxBuffer.'))
            return
          }
          const decoded = stdoutDecoder.write(chunk)
          if (decoded.length === 0) {
            return
          }
          // Reject parser failures rather than letting stream callbacks crash main.
          let shouldStop: boolean | void
          try {
            shouldStop = options.onStdout(decoded)
          } catch (error) {
            stopChild()
            finish(error instanceof Error ? error : new Error(String(error)))
            return
          }
          if (shouldStop === true) {
            stoppedEarly = true
            stopChild()
            finish(null)
          }
        }
        function onStderrData(chunk: Buffer): void {
          stderrBytes += chunk.byteLength
          if (stderrBytes > (options.maxStderrBuffer ?? maxBuffer)) {
            stopChild()
            finish(new Error('git stderr exceeded maxBuffer.'))
            return
          }
          stderr += stderrDecoder.write(chunk)
        }
        function onError(error: Error): void {
          if (lifecycle.shouldIgnoreError(error)) {
            return
          }
          if (lifecycle.shouldStopOnError(error)) {
            stopChild()
          }
          finish(error)
        }
        function onClose(code: number | null): void {
          if (stoppedEarly || code === 0) {
            finish(null)
            return
          }
          finish(Object.assign(new Error(`git exited with ${code}: ${stderr}`), { code }))
        }
        function onAbort(): void {
          stopChild()
          finish(createAbortError())
        }

        function onTimeout(): void {
          stopChild()
          finish(new GitCommandTimeoutError(timeoutMs as number))
        }

        child.stdout?.on('data', onStdoutData)
        child.stderr?.on('data', onStderrData)
        child.on('error', onError)
        child.on('close', onClose)
        options.signal?.addEventListener('abort', onAbort, { once: true })
        if (timeoutMs !== undefined && timeoutMs > 0) {
          timeoutTimer = setTimeout(onTimeout, timeoutMs)
        }
        if (options.signal?.aborted) {
          onAbort()
        }
      })
    try {
      try {
        return await stream(resolved)
      } catch (error) {
        const stdoutBytes =
          error && typeof error === 'object'
            ? (error as { stdoutBytes?: unknown }).stdoutBytes
            : null
        if (
          stdoutBytes === 0 &&
          directWslGitExitCode(error, resolved) !== null &&
          !options.signal?.aborted
        ) {
          await terminationState.current
          const wasMissing = invalidateMissingDirectWslGit(error, resolved)
          resolved = resolveGitCommandWithoutProbe(spawnArgs, gitOptions)
          const result = await stream(resolved)
          disableDirectWslGitAfterSuccessfulFallback(wasMissing, resolved)
          return result
        }
        throw error
      }
    } finally {
      const termination = terminationState.current
      if (termination) {
        void termination.then(grant.release)
      } else {
        grant.release()
      }
    }
  })
}

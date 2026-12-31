import type { SpawnOptions } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import { throwIfWslStopTripped } from '../../wsl/filesystem/wsl-stop-tripwire-scope'
import type { GitExecOptions, GitStreamOptions, GitStreamResult } from './git-exec-options'
import {
  gitOptionalLocksDisabledEnv,
  nonInteractiveGitEnv,
  type GitEnvRecipe
} from './git-environment/git-process-env'
import { attachGitStreamChildTermination, spawnGitStreamChild } from './git-stream-child-spawn'
import type { ResolvedCommand } from './host-routing/wsl-command-resolution'
import { createAbortError } from './process-capture/abort-error'

type GitStreamChildRun = {
  args: string[]
  options: GitStreamOptions
  /** The environment the command was resolved with; undefined leaves building one to the spawner. */
  env: GitExecOptions['env']
  disableOptionalLocks: boolean
  maxBuffer: number
  /** The deadline a timeout names. */
  timeoutMs: number | undefined
  /** The timer for this child; the shell fallback starts it again. */
  remainingMs: number | undefined
  /** Called once a child exists; the promise settles when it, or the process group it leads, has ended. */
  onStarted: (terminated: Promise<void>) => void
}

/** Runs one Git child, handing its stdout to the parser until it closes, fails or is stopped. */
export function runGitStreamChild(
  command: ResolvedCommand,
  run: GitStreamChildRun
): Promise<GitStreamResult> {
  const { args, options, maxBuffer, timeoutMs, remainingMs } = run
  return new Promise<GitStreamResult>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(createAbortError())
      return
    }
    const spawnOptions = gitStreamSpawnOptions(run)
    throwIfWslStopTripped()
    const spawned = spawnGitStreamChild(command, args, spawnOptions)
    const { child } = spawned
    let stopping = false
    const lifecycle = attachGitStreamChildTermination(spawned, () => stopping)
    run.onStarted(lifecycle.terminated)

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
      resolve({ stoppedEarly, stderr })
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
    function onClose(code: number | null, signal: NodeJS.Signals | null): void {
      if (stoppedEarly || code === 0) {
        finish(null)
        return
      }
      finish(
        Object.assign(new Error(`git exited with ${code ?? signal ?? 'unknown'}: ${stderr}`), {
          code,
          signal
        })
      )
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
    if (remainingMs !== undefined && remainingMs > 0) {
      timeoutTimer = setTimeout(onTimeout, remainingMs)
    }
    if (options.signal?.aborted) {
      onAbort()
    }
  })
}

function gitStreamSpawnOptions({ options, env, disableOptionalLocks }: GitStreamChildRun) {
  const stdio: SpawnOptions['stdio'] = ['ignore', 'pipe', 'pipe']
  const gitEnvRecipe: GitEnvRecipe = {
    nonInteractive: true,
    ...(disableOptionalLocks ? { optionalLocksDisabled: true } : {})
  }
  return {
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {}),
    cwd: options.cwd,
    ...(env === undefined
      ? { gitEnvRecipe }
      : {
          env: disableOptionalLocks
            ? gitOptionalLocksDisabledEnv(nonInteractiveGitEnv(env))
            : nonInteractiveGitEnv(env)
        }),
    stdio,
    wslDistro: options.wslDistro,
    windowsHide: true
  }
}

// Runs an agent CLI's own updater, stopping one that hangs without cutting off one that is slow.

import type { ChildProcess } from 'node:child_process'
import { runProcess, spawnProcess } from '@orca/process-host'
import { processGroupExists } from '@orca/process-host/process-tree-termination'

// One waiting on a prompt goes quiet; npm can also stay quiet while it installs, so this is generous.
export const UPDATER_IDLE_MS = 3 * 60_000
// A working update on a slow link can take minutes; past this it stops regardless.
export const UPDATER_MAX_MS = 10 * 60_000
// A child the updater left behind can hold its output open; its exit is what says it finished.
export const AFTER_EXIT_MS = 5_000
const PIPE_CLOSE_GRACE_MS = 500
const OUTPUT_BYTES = 64 * 1024

export type UpdaterRun = Awaited<ReturnType<typeof runProcess>> & {
  /** Why Orca stopped it, in the words the failure dialog shows; null when it ended on its own. */
  stoppedBecause: string | null
  cleanupVerified: boolean
}

export async function runAgentCliUpdater(spec: {
  program: string
  args: readonly string[]
  cwd: string
  env: Record<string, string>
}): Promise<UpdaterRun> {
  const stop = new AbortController()
  let stoppedBecause: string | null = null
  let idle: ReturnType<typeof setTimeout> | undefined
  let afterExit: ReturnType<typeof setTimeout> | undefined
  let terminated = false
  let launched: ChildProcess | undefined
  let pipesClosed = false
  let finishPipes: (() => void) | undefined
  let rootExited = false
  let rootExitedBeforeStop = false
  const stopFor = (reason: string): void => {
    if (!stop.signal.aborted) {
      rootExitedBeforeStop = rootExited
    }
    stoppedBecause ??= reason
    stop.abort()
  }
  const quiet = (): void => {
    if (rootExited) {
      return
    }
    clearTimeout(idle)
    idle = setTimeout(
      () => stopFor(`Stopped after ${UPDATER_IDLE_MS / 60_000} minutes without any output.`),
      UPDATER_IDLE_MS
    )
  }
  try {
    const result = await runProcess(
      {
        ...spec,
        args: [...spec.args],
        timeoutMs: UPDATER_MAX_MS,
        maxOutputBytes: OUTPUT_BYTES,
        terminationBarrier: true,
        onChildTerminated: () => {
          terminated = true
        },
        signal: stop.signal,
        // Spawned here, as runProcess would, so its output and exit can be watched as they happen.
        launch: (launchSpec) => {
          const child = spawnProcess(launchSpec)
          launched = child
          child.stdout?.on('data', quiet)
          child.stderr?.on('data', quiet)
          child.once('exit', () => {
            rootExited = true
            clearTimeout(idle)
            afterExit = setTimeout(
              () => stopFor('The updater exited but left a process holding its output.'),
              AFTER_EXIT_MS
            )
          })
          child.once('close', () => {
            pipesClosed = true
            finishPipes?.()
            if (process.platform !== 'win32' && child.pid && processGroupExists(child.pid)) {
              stopFor('The updater exited but left a process running.')
            }
          })
          quiet()
          return { child, withdrawPendingLaunch: () => {} }
        }
      },
      'tail'
    )
    if (launched && !pipesClosed && terminated) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, PIPE_CLOSE_GRACE_MS)
        finishPipes = () => {
          clearTimeout(timer)
          resolve()
        }
      })
    }
    return {
      ...result,
      // Windows cannot verify an orphaned tree once its root has already exited.
      cleanupVerified:
        terminated &&
        (!launched || pipesClosed) &&
        !(process.platform === 'win32' && rootExitedBeforeStop),
      stoppedBecause: result.timedOut
        ? `Stopped after ${UPDATER_MAX_MS / 60_000} minutes without finishing.`
        : stoppedBecause
    }
  } catch (error) {
    if (terminated) {
      throw error
    }
    return {
      code: null,
      signal: null,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      timedOut: false,
      cleanupVerified: false,
      stoppedBecause
    }
  } finally {
    clearTimeout(idle)
    clearTimeout(afterExit)
    // A detached helper can outlive the group and retain these descriptors indefinitely.
    if (!pipesClosed) {
      launched?.stdout?.destroy()
      launched?.stderr?.destroy()
    }
  }
}

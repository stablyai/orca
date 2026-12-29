import type { ChildProcess } from 'node:child_process'
import { childProcessHasExited } from '@orca/process-host/process-tree-termination'

const DAEMON_CHILD_TERMINATION_GRACE_MS = 5_000
const DAEMON_CHILD_FORCE_EXIT_WAIT_MS = 1_000

export function exitCausedByDeliveredSignal(
  code: number | null,
  signal: NodeJS.Signals | null,
  sentSignals: ReadonlySet<NodeJS.Signals>
): boolean {
  if (sentSignals.size === 0) {
    return false
  }
  if (signal !== null) {
    return sentSignals.has(signal)
  }
  if (code === 0 && sentSignals.has('SIGTERM')) {
    return true
  }
  return process.platform === 'win32' && code === 1
}

/** On failure, signal child.pid: systemd-run --scope execs the daemon in place, without an intermediate child. */
export async function terminateLaunchedDaemonChild(
  child: ChildProcess,
  beforeSignal?: () => Promise<void>
): Promise<boolean> {
  const sentSignals = new Set<NodeJS.Signals>()
  let causedByHostSignal = false
  try {
    if (childProcessHasExited(child)) {
      return false
    }
    await beforeSignal?.()
    if (childProcessHasExited(child)) {
      return false
    }
    await new Promise<void>((resolve, reject) => {
      let gracefulTimer: ReturnType<typeof setTimeout>
      let forcedTimer: ReturnType<typeof setTimeout> | undefined
      let settled = false
      const finish = (error?: unknown): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(gracefulTimer)
        if (forcedTimer) {
          clearTimeout(forcedTimer)
        }
        child.off('exit', onExit)
        if (error) {
          reject(error)
        } else {
          resolve()
        }
      }
      const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
        causedByHostSignal = exitCausedByDeliveredSignal(code, signal, sentSignals)
        finish()
      }
      child.on('exit', onExit)
      gracefulTimer = setTimeout(() => {
        if (child.pid) {
          try {
            process.kill(child.pid, 'SIGKILL')
            sentSignals.add('SIGKILL')
          } catch (error) {
            finish(isNoSuchProcessError(error) ? undefined : error)
            return
          }
        }
        if (!settled) {
          forcedTimer = setTimeout(
            () => finish(new Error('Daemon did not exit after SIGKILL')),
            DAEMON_CHILD_FORCE_EXIT_WAIT_MS
          )
        }
      }, DAEMON_CHILD_TERMINATION_GRACE_MS)
      if (child.pid) {
        try {
          process.kill(child.pid, 'SIGTERM')
          sentSignals.add('SIGTERM')
        } catch (error) {
          finish(isNoSuchProcessError(error) ? undefined : error)
        }
      } else {
        finish()
      }
    })
    return causedByHostSignal
  } finally {
    if (child.connected) {
      child.disconnect()
    }
    child.unref()
  }
}

function isNoSuchProcessError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH'
}

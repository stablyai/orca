import type { ChildProcess } from 'node:child_process'

/** Only the spawned handle is owned; no process-group or orphan-socket cleanup is allowed. */
export function createWorkerLifecycleBrokerShutdown(child: ChildProcess): () => void {
  let requested = false
  let exited = child.exitCode !== null || child.signalCode !== null
  let timer: ReturnType<typeof setTimeout> | undefined
  const onExit = () => {
    exited = true
    clearTimeout(timer)
  }
  child.once('exit', onExit)
  child.once('close', onExit)
  const signal = (value: NodeJS.Signals) => {
    if (!exited && child.pid && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill(value)
      } catch {
        // A failed signal does not authorize a broader target.
      }
    }
  }
  return () => {
    if (requested) {
      return
    }
    requested = true
    child.stdin?.end()
    if (exited || !child.pid) {
      return
    }
    timer = setTimeout(() => {
      if (exited) {
        return
      }
      signal('SIGTERM')
      timer = setTimeout(() => signal('SIGKILL'), 1_000)
      timer.unref()
    }, 1_000)
    timer.unref()
  }
}

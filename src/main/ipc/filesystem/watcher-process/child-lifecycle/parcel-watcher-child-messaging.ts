import type { ChildProcess } from 'node:child_process'
import type { HostToWatcherMessage } from '../../../../filesystem/watcher-process/parcel-watcher-process-protocol'

export function isWatcherChildConnected(
  proc: ChildProcess | null | undefined
): proc is ChildProcess {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null || proc.killed) {
    return false
  }
  if (typeof proc.send === 'function') {
    return proc.connected
  }
  return Boolean(proc.stdin && !proc.stdin.destroyed && proc.stdin.writable)
}

export function sendToWatcherChild(proc: ChildProcess, message: HostToWatcherMessage): void {
  try {
    if (typeof proc.send === 'function' && proc.connected) {
      proc.send(message)
      return
    }
    if (proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
      proc.stdin.write(`${JSON.stringify(message)}\n`)
    }
  } catch {
    // The child's exit handler owns recovery after its IPC/stdio channel closes.
  }
}

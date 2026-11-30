import type { ChildProcess } from 'node:child_process'
import type { HostToWatcherMessage } from '../parcel-watcher-process-protocol'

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

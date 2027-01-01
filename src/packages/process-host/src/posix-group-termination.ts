import type { ChildProcess } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import {
  signalProcessTree,
  forceTerminateProcessTree,
  posixProcessGroupQuiet,
  processGroupExists
} from './process-tree-termination'

// Bound waits for children that ignore TERM.
export const PROCESS_EXIT_GRACE_MS = 2_000

/** Only for children launched in an owned native POSIX group. Normal close preserves hook daemons. */
export function createPosixGroupTermination(
  child: ChildProcess,
  onTerminated: () => void,
  waitForGroup = false,
  graceMs = PROCESS_EXIT_GRACE_MS
): { stop: () => Promise<boolean>; close: () => void } {
  let stopping = false
  let reported = false
  let attempt: Promise<boolean> | undefined
  let grace: ReturnType<typeof setTimeout> | undefined
  let resolveAttempt: ((verified: boolean) => void) | undefined
  const report = (): void => {
    if (reported) {
      return
    }
    reported = true
    clearTimeout(grace)
    onTerminated()
    resolveAttempt?.(true)
  }
  const absent = (): boolean => !child.pid || !processGroupExists(child.pid)
  const forceAfter = (delayMs: number): void => {
    clearTimeout(grace)
    grace = setTimeout(() => {
      grace = undefined
      void forceTerminateProcessTree(child)
        .catch(() => false)
        .then(async (verified) => {
          if (verified) {
            report()
          } else {
            try {
              child.kill('SIGKILL')
            } catch {
              /* handle already closed */
            }
            if (waitForGroup && child.pid) {
              // SIGKILL may still be pending on a busy host after the supervisor's proof deadline.
              while (!reported && !(await posixProcessGroupQuiet(child.pid))) {
                await delay(1_000)
              }
              report()
            }
          }
          resolveAttempt?.(verified)
        })
    }, delayMs)
    if (!waitForGroup) {
      grace.unref?.()
    }
  }
  return {
    stop() {
      if (attempt) {
        return attempt
      }
      stopping = true
      attempt = new Promise<boolean>((resolve) => {
        resolveAttempt = resolve
      })
      if (reported || absent()) {
        report()
        resolveAttempt?.(true)
        return attempt
      }
      void signalProcessTree(child).catch(() => false)
      if (absent()) {
        report()
        return attempt
      }
      // Close after TERM never cancels force unless the entire group is proven absent.
      forceAfter(graceMs)
      return attempt
    },
    close() {
      if (!stopping || absent()) {
        report()
      } else if (grace && graceMs > PROCESS_EXIT_GRACE_MS) {
        // The group id can be reused once the last descendant exits, so a long grace ends when the root closes.
        forceAfter(PROCESS_EXIT_GRACE_MS)
      }
    }
  }
}

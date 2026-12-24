import type { DaemonFileLog } from '../observability/daemon-file-log'
import {
  exitDaemonProcess,
  exitDaemonProcessNow,
  probeWorkerPoolForExit
} from './daemon-process-exit'

export const DAEMON_SHUTDOWN_TIMEOUT_MS = 5_000

type LiveSessionGroups = { killLiveSessionGroupsSync(): void }

/** Force exit if shutdown stalls, including RPC teardown. */
export function createDaemonShutdownDeadline(
  log: DaemonFileLog,
  liveSessions: () => LiveSessionGroups | null,
  exit: () => void = () => exitDaemonProcessNow(0)
): { start: () => void; cancel: () => void; finish: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = (): void => {
    clearTimeout(timer)
    timer = undefined
  }
  return {
    start: () => {
      if (timer) {
        return
      }
      probeWorkerPoolForExit()
      timer = setTimeout(() => {
        log.log('shutdown-error', { message: 'shutdown timeout' })
        log.close()
        // Async teardown may still be reading the process table; never exit with its PTYs unsignalled.
        liveSessions()?.killLiveSessionGroupsSync()
        // Same tick: a client must see a disconnect, not these PTYs' exits, to keep them restorable.
        exit()
      }, DAEMON_SHUTDOWN_TIMEOUT_MS)
      timer.unref()
    },
    cancel,
    finish: () => {
      cancel()
      exitDaemonProcess(0)
    }
  }
}

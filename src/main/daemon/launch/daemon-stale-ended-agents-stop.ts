import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { probeDaemonSocket } from './daemon-launch-paths'
import {
  cleanupDaemonForProtocol,
  DAEMON_SELF_SHUTDOWN_WAIT_MS,
  DaemonShutdownExitTimeoutError
} from './daemon-protocol-cleanup'
import { getDaemonSocketPath } from './daemon-spawner'

/**
 * Stops a stale daemon that refused idle retirement yet runs no terminal or agent: its old code
 * can hold ended agents it never settles, so it would never go idle (#57828). Only the daemon the
 * pid record names is stopped. The ended agents' uncollected output is discarded with it; those
 * relays are what keep the daemon from retiring, so the loss is logged with a count, not avoided.
 */
export async function stopStaleDaemonRunningNothing(
  runtimeDir: string,
  pidRecord: { pid: number } | null
): Promise<boolean> {
  if (!pidRecord) {
    return false
  }
  let endedRelayCount: number | undefined
  try {
    const result = await cleanupDaemonForProtocol(runtimeDir, PROTOCOL_VERSION, pidRecord.pid, {
      unlessRunning: true
    })
    if (!result.cleaned) {
      return false
    }
    endedRelayCount = result.endedRelayCount
  } catch (error) {
    if (!(error instanceof DaemonShutdownExitTimeoutError)) {
      return false
    }
    // Shutdown was sent, so the daemon may still be exiting: look once more before giving up on it.
    if (await probeDaemonSocket(getDaemonSocketPath(runtimeDir, PROTOCOL_VERSION))) {
      console.warn(
        `[daemon] Shutdown sent to stale daemon, but it did not exit within ${DAEMON_SELF_SHUTDOWN_WAIT_MS / 1000} s`
      )
      return false
    }
    endedRelayCount = error.endedRelayCount
  }
  console.warn(
    `[daemon] Stopped stale daemon that ran no terminal or agent; discarded ${endedRelayCount ?? 0} ended agent relay(s) with any uncollected output`
  )
  return true
}

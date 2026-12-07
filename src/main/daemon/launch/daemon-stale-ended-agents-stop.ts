import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'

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
  try {
    const { cleaned, endedRelayCount } = await cleanupDaemonForProtocol(
      runtimeDir,
      PROTOCOL_VERSION,
      pidRecord.pid,
      {
        unlessRunning: true
      }
    )
    if (cleaned) {
      console.warn(
        `[daemon] Stopped stale daemon that ran no terminal or agent; discarded ${endedRelayCount ?? 0} ended agent relay(s) with any uncollected output`
      )
    }
    return cleaned
  } catch {
    return false
  }
}

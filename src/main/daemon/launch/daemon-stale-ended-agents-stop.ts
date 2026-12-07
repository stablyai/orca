import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'

/**
 * Stops a stale daemon that refused idle retirement yet runs no terminal or agent: its old code
 * can hold ended agents it never settles, so it would never go idle (#57828). Only the daemon the
 * pid record names is stopped.
 */
export async function stopStaleDaemonRunningNothing(
  runtimeDir: string,
  pidRecord: { pid: number } | null
): Promise<boolean> {
  if (!pidRecord) {
    return false
  }
  try {
    const { cleaned } = await cleanupDaemonForProtocol(
      runtimeDir,
      PROTOCOL_VERSION,
      pidRecord.pid,
      {
        unlessRunning: true
      }
    )
    if (cleaned) {
      console.warn('[daemon] Stopped stale daemon that ran no terminal or agent, only ended ones')
    }
    return cleaned
  } catch {
    return false
  }
}

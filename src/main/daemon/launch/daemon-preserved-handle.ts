import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { readDaemonPidRecord } from '../endpoint/identity/daemon-endpoint-incarnation'
import { inspectDaemonHostImage } from '../executable-host/linux/daemon-host-image'
import { noteSeveredDaemon } from '../providers/lifecycle/daemon-host-image-state'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'
import type { DaemonProcessHandle } from './daemon-spawner'

// Check every adoption: severed AppImage daemons can answer RPCs but must not receive new terminals.
export function createPreservedDaemonHandle(
  runtimeDir: string,
  pidPath: string,
  identity: DaemonEndpointIdentity | null,
  mode?: 'degraded-new-pty-fallback'
): DaemonProcessHandle {
  const handle: DaemonProcessHandle = {
    adopted: true,
    ...(identity ? { observedIdentity: identity } : {}),
    async shutdown() {
      if (identity) {
        try {
          await cleanupDaemonForProtocol(runtimeDir, PROTOCOL_VERSION, identity)
        } catch (error) {
          if (!(error instanceof DaemonEndpointOwnershipError)) {
            throw error
          }
          console.warn('[daemon] Skipping shutdown of an unverified adopted daemon', error)
        }
      }
    }
  }
  const hostImage = inspectDaemonHostImage(readDaemonPidRecord(pidPath))
  if (hostImage.verdict === 'severed') {
    console.warn(
      `[daemon] DEGRADED MODE: keeping daemon PID ${hostImage.pid} whose AppImage files are gone. Existing sessions keep working; fresh terminals run on the local provider WITHOUT daemon persistence until you restart the terminal daemon.`
    )
    noteSeveredDaemon(hostImage)
    handle.mode = 'degraded-new-pty-fallback'
    handle.quarantine = 'host-image-severed'
    return handle
  }
  if (mode) {
    handle.mode = mode
  }
  return handle
}

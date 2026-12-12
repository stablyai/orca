import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { readDaemonPidRecord } from '../endpoint/identity/daemon-endpoint-incarnation'
import { inspectDaemonHostImage } from '../executable-host/linux/daemon-host-image'
import { noteSeveredDaemon } from '../providers/lifecycle/daemon-host-image-state'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'
import type { DaemonProcessHandle } from './daemon-spawner'

// Check every adoption: severed AppImage daemons can answer RPCs but must not receive new terminals.
export function createPreservedDaemonHandle(
  runtimeDir: string,
  pidPath: string,
  options?: {
    mode?: 'degraded-new-pty-fallback'
    adopted?: boolean
    shutdown?: () => Promise<void>
  }
): DaemonProcessHandle {
  const handle: DaemonProcessHandle = {
    ...(options?.adopted === false ? {} : { adopted: true }),
    shutdown:
      options?.shutdown ??
      (async () => {
        await cleanupDaemonForProtocol(runtimeDir, PROTOCOL_VERSION)
      })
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
  if (options?.mode) {
    handle.mode = options.mode
  }
  return handle
}

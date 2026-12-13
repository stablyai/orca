import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { inspectProcessSignal } from '../../endpoint/identity/daemon-process-inspection'

/** Windows needs incarnation-aware exit proof before drained generations can retire automatically. */
export function supportsLegacyDaemonExitProof(): boolean {
  return process.platform !== 'win32'
}

/** Keeps the pid each legacy daemon last answered with; the client forgets it on disconnect. */
export class LegacyDaemonExitProof {
  private readonly pids = new WeakMap<DaemonPtyAdapter, number>()

  record(adapters: readonly DaemonPtyAdapter[]): void {
    for (const adapter of adapters) {
      const pid =
        typeof adapter.getDaemonIdentity === 'function' ? adapter.getDaemonIdentity()?.pid : null
      if (typeof pid === 'number') {
        this.pids.set(adapter, pid)
      }
    }
  }

  // Require a vanished PID; this legacy PID-only proof fails closed on Windows.
  hasExited(adapter: DaemonPtyAdapter): boolean {
    // Prefer current authenticated identity so a replacement is not judged by its predecessor's PID.
    const pid =
      (typeof adapter.getLastAuthenticatedDaemonIdentity === 'function'
        ? adapter.getLastAuthenticatedDaemonIdentity()?.pid
        : undefined) ?? this.pids.get(adapter)
    return (
      supportsLegacyDaemonExitProof() &&
      pid !== undefined &&
      inspectProcessSignal(pid) === 'missing'
    )
  }
}

import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { inspectProcessSignal } from '../../endpoint/identity/daemon-process-inspection'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { sameDaemonIdentity } from '../../transport/client/daemon-client-hello-handshake'
import { readWindowsProcessCreationTime } from '../../../windows/windows-process-table'

export type WindowsDaemonStart = { identity: DaemonEndpointIdentity; born: number }

// The stream hello must authenticate the same start after the kernel birth sample.
export class WindowsDaemonExitProof {
  private pending: WindowsDaemonStart | null = null
  private exited = false
  start: WindowsDaemonStart | null = null

  observeControl = (identity: DaemonEndpointIdentity | null): void => {
    this.start = null
    this.exited = false
    const born = identity && readWindowsProcessCreationTime(identity.pid)
    this.pending = identity && born !== null ? { identity, born } : null
  }

  authenticated(identity: DaemonEndpointIdentity | null): void {
    this.start =
      this.pending && sameDaemonIdentity(this.pending.identity, identity) ? this.pending : null
    this.pending = null
  }

  matches(start: WindowsDaemonStart): boolean {
    return this.start?.born === start.born && sameDaemonIdentity(this.start.identity, start.identity)
  }

  hasExited(start = this.start): boolean {
    if (!start || !this.matches(start)) {
      return false
    }
    if (!this.exited) {
      const { pid } = start.identity
      const birth = readWindowsProcessCreationTime(pid)
      this.exited = birth === null ? inspectProcessSignal(pid) === 'missing' : birth !== start.born
    }
    return this.exited
  }
}

export function supportsLegacyDaemonExitProof(adapter: DaemonPtyAdapter): boolean {
  return process.platform !== 'win32' || !!adapter.windowsExitProof?.start
}

/** Keeps the pid each legacy daemon last answered with; the client forgets it on disconnect. */
export class LegacyDaemonExitProof {
  private readonly retryAfter = new WeakMap<WindowsDaemonStart, number>()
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

  hasExited(adapter: DaemonPtyAdapter): boolean {
    if (process.platform === 'win32') {
      const proof = adapter.windowsExitProof
      const start = proof?.start
      if (!proof || !start || adapter.hasActiveSessions()) {
        return false
      }
      // A burst of cold restores can all hit the same missing pipe. Only share a refusal.
      const now = performance.now()
      if ((this.retryAfter.get(start) ?? 0) > now) {
        return false
      }
      if (proof.hasExited(start)) {
        return true
      }
      this.retryAfter.set(start, now + 100)
      return false
    }
    // Prefer current authenticated identity so a replacement is not judged by its predecessor's PID.
    const pid =
      (typeof adapter.getLastAuthenticatedDaemonIdentity === 'function'
        ? adapter.getLastAuthenticatedDaemonIdentity()?.pid
        : undefined) ?? this.pids.get(adapter)
    return pid !== undefined && inspectProcessSignal(pid) === 'missing'
  }
}

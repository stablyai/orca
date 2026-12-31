import { isDaemonGoneError } from '../../endpoint/identity/daemon-endpoint-errors'
import { DaemonCrashLoopError } from '../../launch/daemon-respawn-throttle'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { DaemonPtyAdapterOptions, DaemonRespawnReason } from './daemon-pty-adapter-options'
import type { DaemonPtyClosure } from './daemon-pty-closure'
import type { DaemonPtyIdentityAudit } from './daemon-pty-identity-audit'

type DaemonRespawnParts = {
  client: Pick<DaemonClient, 'disconnect'>
  closure: Pick<DaemonPtyClosure, 'adoptionClosed'>
  audit: Pick<DaemonPtyIdentityAudit, 'isRetiredEndpointTokenMissing' | 'observeAuditFailure'>
  stopEventRouting: () => void
}

/** Starts a new daemon in place of one that is gone, once however many callers ask. */
export class DaemonPtyDaemonRespawn {
  private pendingRespawnAdoptionRelease: (() => void) | null = null
  private respawnPromise: Promise<void> | null = null
  private crashLoopThrottled = false

  constructor(
    private readonly parts: DaemonRespawnParts,
    private readonly respawnFn: DaemonPtyAdapterOptions['respawn'] | null
  ) {}

  /** False for a daemon kept from an older Orca. */
  get canRespawn(): boolean {
    return Boolean(this.respawnFn)
  }

  async withDaemonRetry<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      if (this.parts.audit.isRetiredEndpointTokenMissing()) {
        this.parts.audit.observeAuditFailure('token_missing_after_authenticated_disconnect', [
          'token_file'
        ])
      }
      if (this.parts.closure.adoptionClosed || !this.respawnFn || !isDaemonGoneError(err)) {
        throw err
      }
      await this.respawnOnce()
      try {
        return await fn()
      } finally {
        // A tombstone can reject retry before connect; release its temporary adoption lease anyway.
        this.releasePendingRespawnAdoptionLease()
      }
    }
  }

  respawnOnce(message?: string, reason?: DaemonRespawnReason): Promise<void> {
    return (this.respawnPromise ??= this.doRespawn(message, reason).finally(() => {
      this.respawnPromise = null
    }))
  }

  private async doRespawn(
    message = '[daemon] Daemon is gone or not answering — recovering',
    reason: DaemonRespawnReason = 'daemon_died'
  ): Promise<void> {
    if (this.parts.closure.adoptionClosed) {
      throw new Error('Daemon adapter closed before respawn')
    }
    if (reason !== 'daemon_died' || !this.crashLoopThrottled) {
      try {
        console.warn(message)
      } catch {
        // Broken stderr must never block daemon recovery.
      }
    }
    this.parts.stopEventRouting()
    this.parts.client.disconnect()
    this.releasePendingRespawnAdoptionLease()
    let lease: (() => void) | void
    try {
      lease = await this.respawnFn!(reason)
      this.crashLoopThrottled = false
    } catch (error) {
      this.crashLoopThrottled = error instanceof DaemonCrashLoopError
      throw error
    }
    const release = typeof lease === 'function' ? lease : null
    if (this.parts.closure.adoptionClosed) {
      release?.()
      throw new Error('Daemon adapter closed during respawn')
    }
    this.releasePendingRespawnAdoptionLease(release)
  }

  releasePendingRespawnAdoptionLease(nextRelease: (() => void) | null = null): void {
    const release = this.pendingRespawnAdoptionRelease
    this.pendingRespawnAdoptionRelease = nextRelease
    release?.()
  }
}

import { daemonConnectionOrdinal } from './daemon-connection-ordinal'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { DaemonPtyClosure } from './daemon-pty-closure'
import type { DaemonPtyDaemonRecovery } from './daemon-pty-daemon-recovery'
import type { DaemonPtyEventSubscriptions } from './daemon-pty-event-subscriptions'
import type { DaemonPtyIdentityAudit } from './daemon-pty-identity-audit'
import type { DaemonPtySessions } from './daemon-pty-sessions'
import type { DaemonPtySessionExits } from './daemon-pty-session-exits'
import type { DaemonPtySessionProbes } from './daemon-pty-session-probes'
import {
  confirmPreservedEndpointLoss,
  PRESERVED_ENDPOINT_LOSS_PROBE_DELAYS_MS,
  preservedDaemonProcessExited
} from './daemon-preserved-endpoint-loss'

type PreservedHostLossParts = {
  client: DaemonClient
  closure: Pick<DaemonPtyClosure, 'adoptionClosed'>
  sessions: Pick<DaemonPtySessions, 'active'>
  recovery: Pick<DaemonPtyDaemonRecovery, 'awaiting'>
  probes: Pick<DaemonPtySessionProbes, 'canGetSize'>
  audit: Pick<DaemonPtyIdentityAudit, 'getLastAuthenticatedDaemonIdentity'>
  events: Pick<DaemonPtyEventSubscriptions, 'emitWriteUnavailable'>
  exits: Pick<DaemonPtySessionExits, 'endSessionsAsHostLoss'>
  ensureConnected: () => Promise<void>
}

/**
 * Ends every PTY of a daemon kept from an older Orca (no respawn) that never comes back, as host
 * loss, so their panes can cold-restore.
 * Why (#38432): when a kept daemon died, nothing ended its PTYs, so every pane stayed "connected"
 * on a frozen frame and input went nowhere.
 */
export class DaemonPtyPreservedHostLoss {
  private preservedEndpointLossProbe: Promise<void> | null = null
  /** Ordinal of the newest connection this kept daemon lost. */
  private lastLostConnection: number | undefined
  /** Set once this adapter ended its sessions because its endpoint stayed gone. */
  private goneConnection: number | undefined

  constructor(
    private readonly parts: PreservedHostLossParts,
    private readonly probeDelaysMs = PRESERVED_ENDPOINT_LOSS_PROBE_DELAYS_MS,
    private readonly processExited = preservedDaemonProcessExited
  ) {}

  recoverAfterEndpointLoss(): void {
    if (this.parts.sessions.active.size === 0) {
      return
    }
    // Every drop updates this, including ones an in-flight probe never reconnects past.
    this.lastLostConnection = daemonConnectionOrdinal(this.parts.client)
    this.confirmPreservedDaemonLoss()
  }

  /** Proven gone and not reconnected since; a later reconnect restores the daemon's own answers. */
  isProvenGone(): boolean {
    return (
      this.goneConnection !== undefined &&
      this.goneConnection === daemonConnectionOrdinal(this.parts.client) &&
      !this.parts.client.isConnected()
    )
  }

  private confirmPreservedDaemonLoss(): void {
    if (this.preservedEndpointLossProbe || this.parts.closure.adoptionClosed) {
      return
    }
    const lost = this.lastLostConnection
    const stillLost = (): boolean =>
      !this.parts.closure.adoptionClosed &&
      this.parts.sessions.active.size > 0 &&
      !this.parts.client.isConnected()
    const probe = confirmPreservedEndpointLoss({
      connect: () => this.parts.ensureConnected(),
      shouldContinue: () => stillLost() && lost === this.lastLostConnection,
      processExited: () =>
        this.processExited(this.parts.audit.getLastAuthenticatedDaemonIdentity()?.pid),
      delaysMs: this.probeDelaysMs
    })
      .then((verdict) => {
        if (verdict === 'gone' && stillLost() && lost === this.lastLostConnection) {
          this.endPreservedSessionsAsHostLoss()
        } else if (
          !this.parts.closure.adoptionClosed &&
          this.parts.client.isConnected() &&
          // Each re-attach reads its size; without getSize that is a full inventory per pane (N^2).
          this.parts.probes.canGetSize
        ) {
          // The drop detached these streams; panes re-attach as they do on the current daemon.
          for (const id of this.parts.recovery.awaiting) {
            this.parts.events.emitWriteUnavailable({ id, lostConnection: this.lastLostConnection })
          }
        }
      })
      .catch((error) => console.warn('[daemon] Preserved terminal host loss check failed:', error))
      .finally(() => {
        if (this.preservedEndpointLossProbe === probe) {
          this.preservedEndpointLossProbe = null
        }
        // A drop while this probe settled was ignored by the in-flight guard; probe it now.
        if (stillLost()) {
          this.confirmPreservedDaemonLoss()
        }
      })
    this.preservedEndpointLossProbe = probe
  }

  /** Each PTY ends as host loss with its history kept, so its pane can cold-restore. */
  private endPreservedSessionsAsHostLoss(): void {
    const ids = [...this.parts.sessions.active]
    try {
      console.warn(
        `[daemon] Terminal host v${this.parts.client.protocolVersion} is gone - ending ${ids.length} session${ids.length === 1 ? '' : 's'} as host loss`
      )
    } catch {
      // Broken stderr must never block host-loss teardown.
    }
    this.goneConnection = this.lastLostConnection
    this.parts.exits.endSessionsAsHostLoss(ids)
  }
}

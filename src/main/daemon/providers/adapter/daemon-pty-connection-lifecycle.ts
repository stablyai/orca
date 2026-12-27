import type { DaemonPtyCheckpointScheduler } from '../checkpointing/daemon-pty-checkpoint-scheduler'
import type { DaemonPtyDaemonRespawn } from './daemon-pty-daemon-respawn'
import type { DaemonPtyIdentityAudit } from './daemon-pty-identity-audit'
import type { DaemonPtyProducers } from './daemon-pty-producers'
import { supportsColorQueryReplyColors } from '../../protocol/daemon-protocol-version'
import type { DaemonClient } from '../../transport/client/daemon-client'
import { getPtyOwnerDeviceThemes } from '../../../../shared/terminal/pty/ingress/pty-owner-color-query-colors'
import type { TerminalOscColorQueryReplyColors } from '../../../../shared/terminal/protocol/queries/terminal-osc-color-reply'

type ConnectionLifecycleParts = {
  client: Pick<
    DaemonClient,
    | 'protocolVersion'
    | 'ensureConnected'
    | 'ensureConnectedWithin'
    | 'getLastAuthenticatedConnectionGeneration'
    | 'notify'
    | 'onEvent'
  >
  producers: Pick<DaemonPtyProducers, 'flushOwedResumes' | 'resyncBackgrounded'>
  respawn: Pick<DaemonPtyDaemonRespawn, 'releasePendingRespawnAdoptionLease'>
  audit: Pick<DaemonPtyIdentityAudit, 'recordAuthenticatedIdentity'>
  scheduler: Pick<DaemonPtyCheckpointScheduler, 'scheduleCheckpointTimer'>
  onEvent: (event: unknown) => void
}

/** Connects to the daemon, and restores on each new connection what only the old one knew. */
export class DaemonPtyConnectionLifecycle {
  private colorQueryReplyColors: TerminalOscColorQueryReplyColors | null = null
  private colorConnectionGeneration = 0
  private removeEventListener: (() => void) | null = null
  private routesEvents = true

  constructor(private readonly parts: ConnectionLifecycleParts) {}

  setColorQueryReplyColors(colors: TerminalOscColorQueryReplyColors): void {
    this.colorQueryReplyColors = colors
    this.syncColorQueryReplyColors()
  }

  /** One device's changed theme, or every device's: each new connection must also drop those that left meanwhile. */
  syncDeviceThemes(deviceId?: string): void {
    if (!supportsColorQueryReplyColors(this.parts.client.protocolVersion)) {
      return
    }
    const themes = getPtyOwnerDeviceThemes()
    this.parts.client.notify(
      'setColorQueryReplyColors',
      deviceId === undefined
        ? { deviceThemes: Object.fromEntries(themes), replaceDeviceThemes: true }
        : { deviceThemes: { [deviceId]: themes.get(deviceId) ?? null } }
    )
  }

  async ensureConnected(deadlineMs?: number): Promise<void> {
    try {
      // Bound destructive teardown's handshake by its deadline so a wedged connection fails promptly.
      await (deadlineMs !== undefined
        ? this.parts.client.ensureConnectedWithin(Math.max(1, deadlineMs - Date.now()))
        : this.parts.client.ensureConnected())
    } finally {
      // Release the temporary respawn pair once permanent reconnect succeeds or fails.
      this.parts.respawn.releasePendingRespawnAdoptionLease()
    }
    this.parts.audit.recordAuthenticatedIdentity()
    // Sample before installing routing so a fresh connection resyncs daemon-local background state.
    const isFreshConnection = this.removeEventListener === null
    this.setupEventRouting()
    this.parts.scheduler.scheduleCheckpointTimer()
    this.parts.producers.flushOwedResumes()
    if (isFreshConnection) {
      this.parts.producers.resyncBackgrounded()
    }
    const generation = this.parts.client.getLastAuthenticatedConnectionGeneration()
    if (generation !== this.colorConnectionGeneration) {
      this.colorConnectionGeneration = generation
      // Replacement daemons lack colors; pushes sent while disconnected were dropped.
      this.syncColorQueryReplyColors()
      this.syncDeviceThemes()
    }
  }

  private syncColorQueryReplyColors(): void {
    if (
      this.colorQueryReplyColors &&
      supportsColorQueryReplyColors(this.parts.client.protocolVersion)
    ) {
      this.parts.client.notify('setColorQueryReplyColors', { colors: this.colorQueryReplyColors })
    }
  }

  private setupEventRouting(): void {
    if (this.removeEventListener || !this.routesEvents) {
      return
    }
    this.removeEventListener = this.parts.client.onEvent(this.parts.onEvent)
  }

  stopEventRouting(): void {
    this.removeEventListener?.()
    this.removeEventListener = null
  }

  /** Later connections, such as a retained relay's, no longer carry this adapter's terminals. */
  neverRouteEventsAgain(): void {
    this.routesEvents = false
  }
}

import { PROVIDER_SPAWN_PROTOCOL_VERSION } from '../../protocol/daemon-provider-process-protocol'
import type { DaemonClient } from '../../transport/client/daemon-client'
import { daemonConnectionOrdinal } from './daemon-connection-ordinal'
import { GET_SIZE_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { PROVIDER_RELAY_PROTOCOL_VERSION } from '../../protocol/daemon-provider-relay-protocol'
import type { ListSessionsResult } from '../../protocol/daemon-rpc-contract'
import { createPtyExitPayload, emitPtyListeners } from './daemon-pty-listener-emission'
import { DaemonPtyDaemonRecovery } from './daemon-pty-daemon-recovery'
import type { DaemonPtyAdapterOptions } from './daemon-pty-adapter-options'
import {
  confirmPreservedEndpointLoss,
  PRESERVED_ENDPOINT_LOSS_PROBE_DELAYS_MS,
  preservedDaemonProcessExited
} from './daemon-preserved-endpoint-loss'

/**
 * Ends lost PTYs as host loss so their panes can cold-restore: every PTY of a daemon kept from an
 * older Orca (no respawn) that never comes back, and each PTY a respawned replacement does not list.
 * Why (#38432): when a kept daemon died, nothing ended its PTYs, so every pane stayed "connected"
 * on a frozen frame and input went nowhere.
 */
export abstract class DaemonPtyPreservedHostLoss extends DaemonPtyDaemonRecovery {
  /** Starts re-checking a daemon kept at launch: a stale one is replaced once it drains. */
  watchStaleBundleDaemon(): void {
    if (!this.respawnFn || !this.runtimeDir || !this.packagedAppVersion) {
      return
    }
    this.staleBundleRecheck.schedule(() => {
      if (!this.respawnAdoptionClosed) {
        this.replaceStaleBundleDaemonBeforeNewPty().catch((error: unknown) => {
          console.warn('[daemon] Stale daemon recheck failed:', error)
          if (!this.respawnAdoptionClosed) {
            this.watchStaleBundleDaemon()
          }
        })
      }
    })
  }

  private readonly preservedEndpointLossProbeDelaysMs: readonly number[]
  private readonly preservedDaemonExited: (pid: number | undefined) => boolean
  private preservedEndpointLossProbe: Promise<void> | null = null
  /** Ordinal of the newest connection this kept daemon lost. */
  private lastLostConnection: number | undefined
  /** Set once this adapter ended its sessions because its endpoint stayed gone. */
  private preservedEndpointLossDeclared = false

  constructor(opts: DaemonPtyAdapterOptions) {
    super(opts)
    this.preservedEndpointLossProbeDelaysMs =
      opts.preservedEndpointLossProbeDelaysMs ?? PRESERVED_ENDPOINT_LOSS_PROBE_DELAYS_MS
    this.preservedDaemonExited = opts.preservedDaemonExited ?? preservedDaemonProcessExited
    if (this.respawnFn) {
      this.onDaemonIdentityChanged(() => {
        if (this.sessionsAwaitingDaemonRecovery.size > 0) {
          void this.reconcileReplacementSessions().catch((error: unknown) =>
            console.warn('[daemon] Replacement terminal inventory failed:', error)
          )
        }
      })
    }
  }

  // A replacement can inherit running PTYs. Only missing panes need a cold restore.
  private async reconcileReplacementSessions(): Promise<void> {
    const connection = daemonConnectionOrdinal(this.client)
    const pending = [...this.sessionsAwaitingDaemonRecovery].map(
      (id) => [id, this.sessionIncarnations.get(id)] as const
    )
    const { sessions } = await this.client.request<ListSessionsResult>('listSessions', undefined)
    if (
      this.respawnAdoptionClosed ||
      !this.client.isConnected() ||
      daemonConnectionOrdinal(this.client) !== connection
    ) {
      return
    }
    const alive = new Set(
      sessions.filter((session) => session.isAlive).map((session) => session.sessionId)
    )
    this.endSessionsAsHostLoss(
      pending
        .filter(
          ([id, incarnation]) =>
            !alive.has(id) &&
            this.sessionsAwaitingDaemonRecovery.has(id) &&
            this.sessionIncarnations.get(id) === incarnation
        )
        .map(([id]) => id)
    )
  }

  getProviderProcessClient(): DaemonClient | null {
    return this.protocolVersion >= PROVIDER_SPAWN_PROTOCOL_VERSION ? this.client : null
  }

  /** The relay RPCs ride the same client; null on daemons that don't offer them. */
  getProviderRelayClient(): DaemonClient | null {
    return this.protocolVersion >= PROVIDER_RELAY_PROTOCOL_VERSION ? this.client : null
  }

  protected recoverAfterEndpointLoss(): void {
    if (this.respawnFn || this.activeSessionIds.size === 0) {
      super.recoverAfterEndpointLoss()
      return
    }
    // Every drop updates this, including ones an in-flight probe never reconnects past.
    this.lastLostConnection = daemonConnectionOrdinal(this.client)
    this.confirmPreservedDaemonLoss()
  }

  // A host proven gone runs no session, so restores (attached or not) route to the current daemon.
  async probePtyLiveness(id: string): Promise<boolean | null> {
    return this.isProvenGone() ? false : await super.probePtyLiveness(id)
  }

  listsSession(id: string): Promise<boolean | null> {
    return this.isProvenGone() ? Promise.resolve(false) : super.listsSession(id)
  }

  /** Proven gone and not reconnected since; a later reconnect restores the daemon's own answers. */
  private isProvenGone(): boolean {
    return this.preservedEndpointLossDeclared && !this.client.isConnected()
  }

  private confirmPreservedDaemonLoss(): void {
    if (this.preservedEndpointLossProbe || this.respawnAdoptionClosed) {
      return
    }
    const stillLost = (): boolean =>
      !this.respawnAdoptionClosed && this.activeSessionIds.size > 0 && !this.client.isConnected()
    const probe = confirmPreservedEndpointLoss({
      connect: () => this.ensureConnected(),
      shouldContinue: stillLost,
      processExited: () => this.preservedDaemonExited(this.lastAuthenticatedIdentity?.pid),
      delaysMs: this.preservedEndpointLossProbeDelaysMs
    })
      .then((verdict) => {
        if (verdict === 'gone' && stillLost()) {
          this.endPreservedSessionsAsHostLoss()
        } else if (
          !this.respawnAdoptionClosed &&
          this.client.isConnected() &&
          // Each re-attach reads its size; without getSize that is a full inventory per pane (N^2).
          !this.getSizeUnsupported &&
          this.protocolVersion >= GET_SIZE_PROTOCOL_VERSION
        ) {
          // The drop detached these streams; panes re-attach as they do on the current daemon.
          const ids = [...this.sessionsAwaitingDaemonRecovery]
          for (const id of ids) {
            this.emitWriteUnavailable({ id, lostConnection: this.lastLostConnection })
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
    const ids = [...this.activeSessionIds]
    try {
      console.warn(
        `[daemon] Terminal host v${this.protocolVersion} is gone - ending ${ids.length} session${ids.length === 1 ? '' : 's'} as host loss`
      )
    } catch {
      // Broken stderr must never block host-loss teardown.
    }
    this.preservedEndpointLossDeclared = true
    this.endSessionsAsHostLoss(ids)
  }

  private endSessionsAsHostLoss(ids: string[]): void {
    const exits = ids.map((id) => {
      const incarnationId = this.sessionIncarnations.get(id)
      this.hostLossSessionIds.add(id)
      this.clearExitedSessionState(id, -1, incarnationId, { closeHistory: false })
      return createPtyExitPayload(id, { code: -1, incarnationId, hostLost: true })
    })
    // State is settled for every session first, so one throwing listener cannot strand the rest.
    for (const exit of exits) {
      emitPtyListeners(this.exitListeners, (listener) => {
        try {
          listener(exit)
        } catch (error) {
          try {
            console.warn('[daemon] Host-loss exit listener failed:', exit.id, error)
          } catch {
            // Broken stderr must never block remaining host-loss exit notifications.
          }
        }
      })
    }
  }
}

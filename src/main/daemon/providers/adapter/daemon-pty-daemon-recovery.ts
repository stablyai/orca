import * as restart from '../lifecycle/daemon-restart-state'
import * as host from '../../../host/host-shutdown-state'
import { daemonConnectionOrdinal } from './daemon-connection-ordinal'
import type { DaemonPtyClosure } from './daemon-pty-closure'
import type { DaemonPtyDaemonRespawn } from './daemon-pty-daemon-respawn'
import type { DaemonPtyEventSubscriptions } from './daemon-pty-event-subscriptions'
import type { DaemonPtySessions } from './daemon-pty-sessions'
import type { ListSessionsResult } from '../../protocol/daemon-rpc-contract'
import type { DaemonClient } from '../../transport/client/daemon-client'

type DaemonRecoveryParts = {
  client: DaemonClient
  closure: Pick<DaemonPtyClosure, 'adoptionClosed'>
  sessions: Pick<DaemonPtySessions, 'active' | 'incarnations'>
  events: Pick<DaemonPtyEventSubscriptions, 'emitWriteUnavailable'>
  respawn: Pick<
    DaemonPtyDaemonRespawn,
    'canRespawn' | 'releasePendingRespawnAdoptionLease' | 'withDaemonRetry'
  >
  ensureConnected: () => Promise<void>
  endSessionsAsHostLoss: (ids: string[]) => void
}

/** Brings sessions back after their daemon was lost: reconnects, then ends those it no longer has. */
export class DaemonPtyDaemonRecovery {
  private readonly awaitingSessionIds = new Set<string>()
  private writeRecoveryPromise: Promise<void> | null = null
  private writeRecoveryAttempted = false
  private replacementInventoryConnection: number | null = null

  constructor(private readonly parts: DaemonRecoveryParts) {}

  get awaiting(): readonly string[] {
    return [...this.awaitingSessionIds]
  }

  get needsReplacementInventory(): boolean {
    return this.replacementInventoryConnection !== null
  }

  isAwaitingRecovery(sessionId: string): boolean {
    return this.awaitingSessionIds.has(sessionId)
  }

  /** Each lost connection earns one new attempt. */
  awaitActiveSessions(): void {
    this.writeRecoveryAttempted = false
    for (const id of this.parts.sessions.active) {
      this.awaitingSessionIds.add(id)
    }
  }

  reset(): void {
    this.awaitingSessionIds.clear()
    this.replacementInventoryConnection = null
    this.writeRecoveryAttempted = false
  }

  armWriteRecovery(id: string): void {
    this.awaitingSessionIds.add(id)
    this.reconnectAfterWriteFailure()
  }

  private reconnectAfterWriteFailure(): void {
    if (this.writeRecoveryPromise || this.writeRecoveryAttempted) {
      return
    }
    if (
      this.parts.closure.adoptionClosed ||
      !this.parts.respawn.canRespawn ||
      host.isHostShuttingDown()
    ) {
      return
    }
    // Recheck surviving sessions and all fences after each reversible operation settles.
    const pending =
      restart.settledDaemonRestart() ??
      host.pendingHostQuitVeto() ??
      host.pendingHostUninstallValidation()
    const signal = host.getHostDaemonLaunchSignal()
    const finish = (error?: unknown): void => {
      this.writeRecoveryPromise = null
      // A restart or validation may have settled before the respawn rejection arrives.
      if (pending || signal.aborted || error instanceof restart.LocalPtyProviderChangedError) {
        this.writeRecoveryAttempted = false
        if (this.awaitingSessionIds.size > 0) {
          this.recoverAfterEndpointLoss()
        }
      } else if (error) {
        console.warn('[daemon] Failed to recover after rejected PTY input:', error)
      }
    }
    if (pending) {
      this.writeRecoveryPromise = pending.then(finish)
      return
    }
    if (host.isHostUninstallFenced()) {
      return
    }
    this.writeRecoveryAttempted = true
    // Notify every pane before clearing active IDs so sibling recovery passes the renderer's liveness gate.
    this.notifyActiveSessionsWriteUnavailable()
    this.writeRecoveryPromise = this.parts.respawn
      .withDaemonRetry(() => this.parts.ensureConnected())
      .finally(() => this.parts.respawn.releasePendingRespawnAdoptionLease())
      .then(finish, finish)
  }

  // Reconnect on endpoint loss without waiting for input; only daemon-gone errors permit respawn.
  recoverAfterEndpointLoss(): void {
    if (this.parts.sessions.active.size > 0) {
      this.reconnectAfterWriteFailure()
    }
  }

  private notifyActiveSessionsWriteUnavailable(): void {
    // Snapshot IDs before callbacks mutate the set so no sibling misses recovery.
    const ids = [...this.parts.sessions.active]
    // A live connection that refused input lost no stream, so only a dropped one is named.
    const lostConnection = this.parts.client.isConnected()
      ? undefined
      : daemonConnectionOrdinal(this.parts.client)
    for (const id of ids) {
      this.awaitingSessionIds.add(id)
      this.parts.events.emitWriteUnavailable({ id, lostConnection })
    }
  }

  clearSessionAwaitingRecovery(sessionId: string): void {
    this.awaitingSessionIds.delete(sessionId)
    if (this.awaitingSessionIds.size === 0) {
      this.replacementInventoryConnection = null
      this.writeRecoveryAttempted = false
    }
  }

  // A replacement can inherit running PTYs. Only missing panes need a cold restore.
  async reconcileReplacementSessions(): Promise<void> {
    const connection = this.parts.client.getAuthenticatedConnectionGeneration()
    if (
      connection === null ||
      connection === this.replacementInventoryConnection ||
      this.parts.closure.adoptionClosed ||
      this.awaitingSessionIds.size === 0
    ) {
      return
    }
    // A dropped reply is still owed when the same replacement reconnects.
    this.replacementInventoryConnection = connection
    const pending = [...this.awaitingSessionIds].map(
      (id) => [id, this.parts.sessions.incarnations.get(id)] as const
    )
    const { sessions } = await this.parts.client.request<ListSessionsResult>(
      'listSessions',
      undefined
    )
    if (
      this.parts.closure.adoptionClosed ||
      this.parts.client.getAuthenticatedConnectionGeneration() !== connection
    ) {
      return
    }
    this.replacementInventoryConnection = null
    const alive = new Set(
      sessions.filter((session) => session.isAlive).map((session) => session.sessionId)
    )
    this.parts.endSessionsAsHostLoss(
      pending
        .filter(
          ([id, incarnation]) =>
            !alive.has(id) &&
            this.awaitingSessionIds.has(id) &&
            this.parts.sessions.incarnations.get(id) === incarnation
        )
        .map(([id]) => id)
    )
  }
}

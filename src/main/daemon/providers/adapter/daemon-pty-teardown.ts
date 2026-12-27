import type { HistoryManager } from '../../history/storage/history-manager'
import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { DaemonPtyCheckpointPersistence } from '../checkpointing/daemon-pty-checkpoint-persistence'
import type { DaemonPtyCheckpointScheduler } from '../checkpointing/daemon-pty-checkpoint-scheduler'
import type { CheckpointNeeds } from '../checkpointing/daemon-checkpoint-needs'
import { readDaemonWslQuitCwds } from '../wsl/daemon-wsl-sleep-cwd'
import type { DaemonPtyAdapterOptions } from './daemon-pty-adapter-options'
import type { DaemonPtyClosure } from './daemon-pty-closure'
import type { DaemonPtyColdRestores } from './daemon-pty-cold-restores'
import type { DaemonPtyConnectionLifecycle } from './daemon-pty-connection-lifecycle'
import type { DaemonPtyDaemonRecovery } from './daemon-pty-daemon-recovery'
import type { DaemonPtyDaemonRespawn } from './daemon-pty-daemon-respawn'
import type { DaemonPtyIdentityAudit } from './daemon-pty-identity-audit'
import type { DaemonPtyIdleReplacement } from './daemon-pty-idle-replacement'
import type { DaemonPtyProducers } from './daemon-pty-producers'
import type { DaemonPtySessionShutdown } from './daemon-pty-session-shutdown'
import type { DaemonPtySessions } from './daemon-pty-sessions'

/** Quit's whole wait for bridge shell folders; a slow distro must not hold up quitting. */
const QUIT_WSL_CWD_BUDGET_MS = 1_000

/** A wedged daemon, the usual reason to restart, must not hold its own restart up for long. */
const RESTART_CHECKPOINT_BUDGET_MS = 2_000

type TeardownParts = {
  client: DaemonClient
  closure: DaemonPtyClosure
  historyManager: HistoryManager | null
  sessions: Pick<DaemonPtySessions, 'active' | 'wslDistros' | 'wslPaneKeys'>
  needs: Pick<CheckpointNeeds, 'clearDirty'>
  scheduler: Pick<
    DaemonPtyCheckpointScheduler,
    'checkpointAllSessions' | 'reset' | 'runExclusiveCheckpoint'
  >
  checkpoints: Pick<DaemonPtyCheckpointPersistence, 'probedShellCwds'>
  coldRestores: Pick<DaemonPtyColdRestores, 'clearPayloads'>
  producers: Pick<DaemonPtyProducers, 'clearPauses' | 'holdAll' | 'resumeAllPaused'>
  recovery: Pick<DaemonPtyDaemonRecovery, 'reset'>
  respawn: Pick<DaemonPtyDaemonRespawn, 'releasePendingRespawnAdoptionLease'>
  replacement: Pick<DaemonPtyIdleReplacement, 'stopWatching'>
  audit: Pick<DaemonPtyIdentityAudit, 'dropListeners'>
  connection: Pick<DaemonPtyConnectionLifecycle, 'neverRouteEventsAgain' | 'stopEventRouting'>
  shutdowns: Pick<DaemonPtySessionShutdown, 'inFlightSleeps'>
  /** Remove the listeners this adapter keeps on its client. */
  stopWatchingRetirement: () => void
  stopWatchingConnection: () => void
  onIdleRetirementAccepted: DaemonPtyAdapterOptions['onIdleRetirementAccepted']
}

/** Lets go of the daemon for good, leaving its sessions running and their history recoverable. */
export class DaemonPtyTeardown {
  private disconnectOnlyPromise: Promise<void> | null = null

  constructor(private readonly parts: TeardownParts) {}

  get isDisconnecting(): boolean {
    return this.disconnectOnlyPromise !== null
  }

  dispose(disconnectClient = true): void {
    this.parts.stopWatchingRetirement()
    this.parts.stopWatchingConnection()
    this.parts.connection.neverRouteEventsAgain()
    this.parts.replacement.stopWatching()
    this.parts.closure.closeForGood()
    this.parts.sessions.active.clear()
    this.parts.recovery.reset()
    this.parts.respawn.releasePendingRespawnAdoptionLease()
    this.parts.scheduler.reset()
    this.clearSharedSessionCaches()
    this.parts.audit.dropListeners()
    this.parts.connection.stopEventRouting()
    if (!disconnectClient) {
      return
    }
    this.parts.closure.clientDisconnected = true
    this.parts.historyManager
      ?.dispose()
      .catch((err) => console.warn('[history] dispose failed:', err))
    this.parts.client.disconnect()
  }

  /** Saves every screen before its daemon is stopped; the returned call undoes the hold if it was not. */
  async holdAndSaveForRestart(): Promise<() => void> {
    // Output shown after the save would be missing from the restored screen.
    const release = this.parts.producers.holdAll(this.parts.sessions.active)
    await this.parts.scheduler
      .runExclusiveCheckpoint(() => this.parts.scheduler.checkpointAllSessions(), {
        callerDeadlineMs: Date.now() + RESTART_CHECKPOINT_BUDGET_MS
      })
      .catch((err) => console.warn('[history] checkpoint before restart failed:', err))
    return release
  }

  // Checkpoint without marking history ended so a daemon crash after app quit remains recoverable.
  async disconnectOnly(): Promise<void> {
    if (!this.disconnectOnlyPromise) {
      this.parts.stopWatchingRetirement()
      this.parts.replacement.stopWatching()
      this.parts.closure.closeForGood()
      this.parts.recovery.reset()
      this.parts.respawn.releasePendingRespawnAdoptionLease()
      this.disconnectOnlyPromise = this.finishDisconnectOnly(this.parts.shutdowns.inFlightSleeps)
    }
    await this.disconnectOnlyPromise
  }

  private async finishDisconnectOnly(keepHistoryShutdowns: Promise<void>[]): Promise<void> {
    // Let admitted sleep shutdowns finish recovery and kill RPCs before disconnecting their client.
    await Promise.allSettled(keepHistoryShutdowns)
    this.parts.closure.adoptionClosed = true
    const shellCwds = await readDaemonWslQuitCwds(
      this.wslBridgePanesForQuit(),
      QUIT_WSL_CWD_BUDGET_MS
    )
    await this.parts.scheduler.runExclusiveCheckpoint(
      async () => {
        shellCwds.forEach((cwd, id) => this.parts.checkpoints.probedShellCwds.set(id, cwd))
        try {
          await this.parts.scheduler.checkpointAllSessions()
        } finally {
          shellCwds.forEach((_, id) => this.parts.checkpoints.probedShellCwds.delete(id))
        }
      },
      { rescheduleDirty: false }
    )
    // Daemon PTYs survive disconnect; resume producers so warm reattach does not wait for a pause failsafe.
    this.parts.producers.resumeAllPaused()
    this.clearSharedSessionCaches()
    this.parts.connection.stopEventRouting()
    if (this.parts.client.protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION) {
      try {
        const deadlineMs = Date.now() + 250
        const left = () => Math.max(1, deadlineMs - Date.now())
        if (!this.parts.client.isConnected()) {
          await this.parts.client.ensureConnectedWithin(left())
        }
        // Capture live identity BEFORE dispatching shutdownIfIdle: disconnect can clear client identity before reply resolves.
        const targetIdentity = this.parts.client.getDaemonIdentity()
        const reply = await this.parts.client.request<{ retiring?: boolean }>(
          'shutdownIfIdle',
          undefined,
          left()
        )
        if (reply?.retiring === true && targetIdentity) {
          this.parts.onIdleRetirementAccepted?.(targetIdentity)
        }
      } catch {
        // Closing auth sockets still permits the daemon to retire itself once empty.
      }
    }
    this.parts.closure.clientDisconnected = true
    this.parts.client.disconnect()
  }

  private wslBridgePanesForQuit(): { sessionId: string; paneKey: string; wslDistro: string }[] {
    return [...this.parts.sessions.active].flatMap((sessionId) => {
      const wslDistro = this.parts.sessions.wslDistros.get(sessionId)
      const paneKey = this.parts.sessions.wslPaneKeys.get(sessionId)
      return wslDistro && paneKey ? [{ sessionId, paneKey, wslDistro }] : []
    })
  }

  private clearSharedSessionCaches(): void {
    this.parts.needs.clearDirty()
    this.parts.coldRestores.clearPayloads()
    this.parts.sessions.wslDistros.clear()
    this.parts.sessions.wslPaneKeys.clear()
    this.parts.producers.clearPauses()
  }
}

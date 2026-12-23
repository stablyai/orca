import type { DaemonClient } from '../../transport/client/daemon-client'
import type { DaemonPtyRouterDataEvent } from '../../protocol/daemon-pty-router-events'
import { removeDaemonListener } from '../../observability/daemon-listener-registry'
import { emitPtyListeners } from './daemon-pty-listener-emission'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import { DaemonPtySessionInventory } from './daemon-pty-session-inventory'
import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { requestClientIdleRetirement } from '../routing/daemon-legacy-idle-retirement'
import type { DaemonIdleRetirementResult } from './daemon-pty-runtime-state'
import type {
  PtyBackgroundStreamEvent,
  PtyWriteUnavailableEvent
} from '../../../providers/pty/events'
import { readDaemonWslQuitCwds } from '../wsl/daemon-wsl-sleep-cwd'
import { settleRetiredProviderRelayStart } from '../../../provider-relay/provider-relay-ownership'

export abstract class DaemonPtyEventSubscriptions extends DaemonPtySessionInventory {
  private retiredInstance: string | undefined
  private releaseRetiredFenceOnSuccessor = false
  private readonly removeRetirementReconnectListener = this.client.connectedListeners.add(() =>
    this.reconcileRetiredAdmission()
  )
  private idleRetirement: {
    expectedInstance: string | undefined
    canDispatch: (() => boolean) | undefined
    request: Promise<DaemonIdleRetirementResult>
  } | null = null

  private addListener<T>(list: T[], cb: T): () => void {
    list.push(cb)
    return () => removeDaemonListener(list, cb)
  }
  onData = (cb: (payload: DaemonPtyRouterDataEvent) => void): (() => void) =>
    this.addListener(this.dataListeners, cb)
  onBackgroundStreamEvent = (cb: (payload: PtyBackgroundStreamEvent) => void): (() => void) =>
    this.addListener(this.backgroundStreamListeners, cb)
  onReplay =
    (_cb: (payload: { id: string; data: string }) => void): (() => void) =>
    () => {}
  onExit = (
    cb: (payload: { id: string; code: number; incarnationId?: PtyIncarnationId }) => void
  ): (() => void) => this.addListener(this.exitListeners, cb)
  onWriteUnavailable = (cb: (payload: PtyWriteUnavailableEvent) => void): (() => void) =>
    this.addListener(this.writeUnavailableListeners, cb)

  protected emitWriteUnavailable(id: string, lostConnection?: number): void {
    const event: PtyWriteUnavailableEvent =
      lostConnection === undefined ? { id } : { id, lostConnection }
    emitPtyListeners(this.writeUnavailableListeners, (listener) => {
      try {
        listener(event)
      } catch (error) {
        console.warn('[daemon] Write unavailable listener failed:', error)
      }
    })
  }
  isRetainedForChats = (): boolean => this.client.getDaemonIdentity()?.retainedForChats === true
  protected removeRecoveryListener?: () => void
  onLegacyReleased = (listener: (retained: boolean) => void): (() => void) => (
    this.client.legacyReleaseListeners.add(listener),
    () => this.client.legacyReleaseListeners.delete(listener)
  )
  /** Detach PTY listeners and timers while keeping the authenticated client alive for chat relays. */
  detachForRetainedRelays = (): DaemonClient => (this.dispose(false), this.client)
  // Restart leaves history recoverable while permanently closing this adapter's spawn path.
  retireForRestart(): void {
    this.dispose(false)
    this.clientDisconnectedForTeardown = true
    this.client.disconnect()
  }

  dispose(disconnectClient = true): void {
    this.removeRetirementReconnectListener()
    this.removeRuntimeDisconnectListener()
    this.removeRecoveryListener?.()
    this.removeRecoveryListener = undefined
    this.staleBundleRecheck.cancel()
    this.permanentlyClosed = this.respawnAdoptionClosed = true
    this.activeSessionIds.clear()
    this.sessionsAwaitingDaemonRecovery.clear()
    this.writeRecoveryAttempted = false
    this.releasePendingRespawnAdoptionLease()
    this.stopCheckpointTimer()
    this.sessionsNeedingFullCheckpoint.clear()
    this.sessionsNeedingLiveCheckpoint.clear()
    this.sessionsNeedingContinuityCheckpoint.clear()
    this.overlayDeadlineWarnedSessionIds.clear()
    this.periodicDeadlineWarnedSessionIds.clear()
    this.nonFinalAdmissionDeniedSessionIds.clear()
    this.clearSharedSessionCaches()
    this.auditObservationListeners.length = this.identityChangeListeners.length = 0
    this.removeEventListener?.()
    this.removeEventListener = null
    if (!disconnectClient) {
      return
    }
    this.clientDisconnectedForTeardown = true
    this.historyManager?.dispose().catch((err) => console.warn('[history] dispose failed:', err))
    this.client.disconnect()
  }

  async establishLifecycleLease(): Promise<void> {
    if (this.protocolVersion < CLEAN_DISCONNECT_PROTOCOL_VERSION) {
      return
    }
    // An authenticated pair cancels adoption timeout and lets even an unused adapter retire its empty daemon.
    await this.client.ensureConnected()
    this.recordAuthenticatedIdentity()
  }

  async requestIdleRetirement(
    expectedInstance?: string,
    canDispatch?: () => boolean
  ): Promise<DaemonIdleRetirementResult> {
    const instance = this.client.getDaemonIdentity()?.launchNonce
    if (
      (expectedInstance !== undefined && instance !== expectedInstance) ||
      canDispatch?.() === false
    ) {
      return { state: 'unverifiable' }
    }
    if (this.protocolVersion < CLEAN_DISCONNECT_PROTOCOL_VERSION) {
      return { state: 'unsupported' }
    }
    if (this.idleRetirementState === 'retiring') {
      return this.hasRetiredForIdle() ? { state: 'retiring' } : { state: 'unverifiable' }
    }
    const pending = this.idleRetirement
    if (pending) {
      if (expectedInstance !== pending.expectedInstance || canDispatch !== pending.canDispatch) {
        return { state: 'unverifiable' }
      }
      const result = await pending.request
      return result.state === 'retiring' && (!this.hasRetiredForIdle() || canDispatch?.() === false)
        ? { state: 'unverifiable' }
        : result
    }
    if (
      this.disconnectOnlyPromise ||
      (this.respawnAdoptionClosed && this.idleRetirementState === 'open')
    ) {
      return { state: 'unverifiable' }
    }
    this.idleRetirementAdmissionClosed = this.respawnAdoptionClosed = true
    this.idleRetirementState = 'checking'
    const request = this.finishIdleRetirementRequest(expectedInstance, canDispatch).finally(() => {
      if (this.idleRetirement?.request === request) {
        this.idleRetirement = null
      }
    })
    return (this.idleRetirement = { expectedInstance, canDispatch, request }).request
  }

  private async finishIdleRetirementRequest(
    expectedInstance: string | undefined,
    canDispatch?: () => boolean
  ): Promise<DaemonIdleRetirementResult> {
    try {
      await this.client.ensureConnected()
    } catch {
      // No retirement RPC was sent; reopen this adapter's admission.
      this.reopenAfterRefusedIdleRetirement()
      return { state: 'unverifiable' }
    }
    const liveIdentity = this.client.getDaemonIdentity()
    const instance = liveIdentity?.launchNonce
    if (
      !liveIdentity ||
      (expectedInstance !== undefined && instance !== expectedInstance) ||
      (canDispatch && !canDispatch())
    ) {
      this.reopenAfterRefusedIdleRetirement()
      return { state: 'unverifiable' }
    }
    const result = await requestClientIdleRetirement(this.client)
    if (result.state === 'retiring') {
      this.onIdleRetirementAccepted?.(liveIdentity)
      this.retiredInstance = instance
      if (instance) {
        settleRetiredProviderRelayStart(instance)
      }
      this.idleRetirementState = 'retiring'
      return this.hasRetiredForIdle() ? { state: 'retiring' } : { state: 'unverifiable' }
    }
    if (result.state === 'busy') {
      return this.reopenAfterRefusedIdleRetirement()
        ? { ...result, admissionReopened: true }
        : result
    }
    // The daemon may have accepted before contact was lost; keep admission and respawn fenced.
    this.idleRetirementState = 'unverifiable'
    return result
  }

  isIdleRetirementAdmissionClosed = (): boolean => this.idleRetirementAdmissionClosed
  hasRetiredForIdle(): boolean {
    if (this.idleRetirementState !== 'retiring') {
      return false
    }
    const latest =
      this.client.getDaemonIdentity() ??
      this.client.getLastHelloDaemonIdentity() ??
      this.getLastAuthenticatedDaemonIdentity()
    return latest === null || latest.launchNonce === this.retiredInstance
  }

  /** Reopens admission an idle-retirement attempt fenced without retiring the daemon. */
  releaseIdleRetirementFence(): void {
    if (this.idleRetirementState === 'retiring') {
      this.releaseRetiredFenceOnSuccessor = true
      this.reconcileRetiredAdmission()
    } else if (this.idleRetirementState !== 'unverifiable' && !this.idleRetirement) {
      this.reopenAfterRefusedIdleRetirement()
    }
  }

  private reconcileRetiredAdmission(): void {
    const launchNonce = this.client.getDaemonIdentity()?.launchNonce
    if (
      !this.releaseRetiredFenceOnSuccessor ||
      this.retiredInstance === undefined ||
      this.disconnectOnlyPromise ||
      launchNonce === undefined ||
      launchNonce === this.retiredInstance
    ) {
      return
    }
    this.reopenAfterRefusedIdleRetirement()
  }

  private wslBridgePanesForQuit(): { sessionId: string; paneKey: string; wslDistro: string }[] {
    return [...this.activeSessionIds].flatMap((sessionId) => {
      const wslDistro = this.wslDistrosBySessionId.get(sessionId)
      const paneKey = this.wslPaneKeysBySessionId.get(sessionId)
      return wslDistro && paneKey ? [{ sessionId, paneKey, wslDistro }] : []
    })
  }

  private reopenAfterRefusedIdleRetirement(): boolean {
    if (this.permanentlyClosed) {
      return false
    }
    this.idleRetirementState = 'open'
    this.retiredInstance = undefined
    this.releaseRetiredFenceOnSuccessor =
      this.idleRetirementAdmissionClosed =
      this.respawnAdoptionClosed =
        false
    return true
  }

  // Checkpoint without marking history ended so a daemon crash after app quit remains recoverable.
  async disconnectOnly(): Promise<void> {
    if (!this.disconnectOnlyPromise) {
      this.removeRetirementReconnectListener()
      this.staleBundleRecheck.cancel()
      this.permanentlyClosed = this.respawnAdoptionClosed = true
      this.sessionsAwaitingDaemonRecovery.clear()
      this.writeRecoveryAttempted = false
      this.releasePendingRespawnAdoptionLease()
      this.disconnectOnlyPromise = this.finishDisconnectOnly([...this.keepHistoryShutdowns])
    }
    await this.disconnectOnlyPromise
  }

  protected async finishDisconnectOnly(keepHistoryShutdowns: Promise<void>[]): Promise<void> {
    // Let admitted sleep shutdowns finish recovery and kill RPCs before disconnecting their client.
    await Promise.allSettled(keepHistoryShutdowns)
    this.respawnAdoptionClosed = true
    const shellCwds = await readDaemonWslQuitCwds(
      this.wslBridgePanesForQuit(),
      this.quitWslCwdBudgetMs
    )
    await this.runExclusiveCheckpoint(
      async () => {
        shellCwds.forEach((cwd, id) => this.probedShellCwds.set(id, cwd))
        try {
          await this.checkpointAllSessions()
        } finally {
          shellCwds.forEach((_, id) => this.probedShellCwds.delete(id))
        }
      },
      { rescheduleDirty: false }
    )
    // Daemon PTYs survive disconnect; resume producers so warm reattach does not wait for a pause failsafe.
    for (const id of this.pausedProducerSessionIds) {
      this.client.notify('resumePty', { sessionId: id })
    }
    this.clearSharedSessionCaches()
    this.removeEventListener?.()
    this.removeEventListener = null
    if (this.protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION) {
      try {
        const deadlineMs = Date.now() + 250
        const left = () => Math.max(1, deadlineMs - Date.now())
        if (!this.client.isConnected()) {
          await this.client.ensureConnectedWithin(left())
        }
        // Capture live identity BEFORE dispatching shutdownIfIdle: disconnect can clear client identity before reply resolves.
        const targetIdentity = this.client.getDaemonIdentity()
        const reply = await this.client.request<{ retiring?: boolean }>(
          'shutdownIfIdle',
          undefined,
          left()
        )
        if (reply?.retiring === true && targetIdentity) {
          this.onIdleRetirementAccepted?.(targetIdentity)
        }
      } catch {
        // Closing auth sockets still permits the daemon to retire itself once empty.
      }
    }
    this.clientDisconnectedForTeardown = true
    this.client.disconnect()
  }

  private clearSharedSessionCaches(): void {
    this.dirtySessionVersions.clear()
    this.lastFullCheckpointAt.clear()
    this.coldRestoreCache.clear()
    this.wslDistrosBySessionId.clear()
    this.wslPaneKeysBySessionId.clear()
    this.pausedProducerSessionIds.clear()
    this.producerResumesOwedOnReconnect.clear()
  }
}

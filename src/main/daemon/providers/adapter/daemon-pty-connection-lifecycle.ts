import { readFile } from 'node:fs/promises'
import {
  classifyDaemonAuditFailure,
  type DaemonAuditObservation
} from '../../observability/daemon-audit-classifier'
import type {
  DaemonAuditTrigger,
  DaemonEvidenceSource
} from '../../../../shared/terminal/daemon/daemon-audit-eligibility'
import {
  exactDaemonIncarnationForPidRecord,
  sameEndpointIdentity
} from '../../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'

import type { ExactDaemonIncarnation } from '../../endpoint/identity/daemon-incarnation-evidence-types'
import { notifyDaemonAuditListeners } from '../../observability/daemon-listener-registry'
import { isStrandedDaemonConnection } from './daemon-held-connection'
import { DaemonPtyEventSubscriptions } from './daemon-pty-event-subscriptions'
import {
  parseDaemonPidFile,
  type ParsedDaemonPid
} from '../../endpoint/identity/daemon-pid-file-parse'
import { supportsColorQueryReplyColors } from '../../protocol/daemon-protocol-version'
import type { TerminalOscColorQueryReplyColors } from '../../../../shared/terminal/protocol/queries/terminal-osc-color-reply'

export abstract class DaemonPtyConnectionLifecycle extends DaemonPtyEventSubscriptions {
  private colorQueryReplyColors: TerminalOscColorQueryReplyColors | null = null

  setColorQueryReplyColors(colors: TerminalOscColorQueryReplyColors): void {
    this.colorQueryReplyColors = colors
    this.syncColorQueryReplyColors()
  }

  protected async ensureConnected(deadlineMs?: number): Promise<void> {
    try {
      // Bound destructive teardown's handshake by its deadline so a wedged connection fails promptly.
      await (deadlineMs !== undefined
        ? this.client.ensureConnectedWithin(Math.max(1, deadlineMs - Date.now()))
        : this.client.ensureConnected())
    } finally {
      // Release the temporary respawn pair once permanent reconnect succeeds or fails.
      this.releasePendingRespawnAdoptionLease()
    }
    this.recordAuthenticatedIdentity()
    // Sample before installing routing so a fresh connection resyncs daemon-local background state.
    const isFreshConnection = this.removeEventListener === null
    this.setupEventRouting()
    this.scheduleCheckpointTimer()
    this.flushOwedProducerResumes()
    if (isFreshConnection) {
      this.resyncBackgroundedSessions()
      // Replacement daemons lack colors; pushes sent while disconnected were dropped.
      this.syncColorQueryReplyColors()
    }
  }

  /** A slow daemon still streams its sessions, so their connection closes only if the check leaves it stranded. */
  protected holdConnectionForRespawn(): (helloAttempts: number) => Promise<void> {
    const stopEventRouting = (): void => {
      this.removeEventListener?.()
      this.removeEventListener = null
    }
    const held =
      this.activeSessionIds.size > 0 ? this.client.getAuthenticatedConnectionGeneration() : null
    if (held === null) {
      stopEventRouting()
      this.client.disconnect()
      return async () => {}
    }
    this.inputDuringHold = false
    this.client.heldGeneration = held
    this.client.abandonRetryable()
    const stopWatchingClose = this.client.onConnectionClosed(() => {
      this.client.heldGeneration = null
      stopEventRouting()
      if (this.inputDuringHold) {
        // A closed connection would have refused that input and started this recovery.
        this.reconnectAfterWriteFailure()
      }
    })
    return async (helloAttempts) => {
      if (await isStrandedDaemonConnection(this.client, held, helloAttempts)) {
        this.client.disconnect()
      }
      this.client.heldGeneration = null
      stopWatchingClose()
    }
  }

  protected abstract reconnectAfterWriteFailure(): void

  /** An operation begun during the check shares its outcome, as one refused by a closed connection does. */
  protected async joinHeldRespawn(): Promise<void> {
    if (this.client.heldGeneration) {
      await this.respawnPromise
    }
  }

  /** Teardown's final requests must not wait on a daemon that is not answering. */
  protected closeHeldConnection(): void {
    if (this.client.heldGeneration) {
      this.client.disconnect()
    }
  }

  private syncColorQueryReplyColors(): void {
    if (this.colorQueryReplyColors && supportsColorQueryReplyColors(this.protocolVersion)) {
      this.client.notify('setColorQueryReplyColors', { colors: this.colorQueryReplyColors })
    }
  }

  protected recordAuthenticatedIdentity(): void {
    const current = this.client.getDaemonIdentity()
    if (!current) {
      return
    }
    const previous = this.lastAuthenticatedIdentity
    if (previous && sameEndpointIdentity(previous, current)) {
      return
    }
    if (previous) {
      // Recheck capabilities for each incarnation: the replacement may support them.
      this.getSizeUnsupported = false
      this.focusLossReportRejected = false
    }
    this.lastAuthenticatedIdentity = { ...current }
    this.exactDaemonIncarnation = exactDaemonIncarnationForPidRecord(current, this.pidRecord)
    if (!previous) {
      return
    }
    const event = { previous: { ...previous }, current: { ...current } }
    notifyDaemonAuditListeners(this.identityChangeListeners, event)
  }

  protected async resolveExactDaemonIncarnation(
    exactIncarnation: ExactDaemonIncarnation | null
  ): Promise<ExactDaemonIncarnation | null> {
    if (!exactIncarnation) {
      return null
    }
    const needsLinuxFields =
      process.platform === 'linux' &&
      (!exactIncarnation.linuxStartTicks || !exactIncarnation.bootId)
    const needsLaunchPaths = !exactIncarnation.launchSocketPath && !exactIncarnation.launchTokenPath
    if (!needsLinuxFields && !needsLaunchPaths) {
      return exactIncarnation
    }
    const cachedIncarnation = exactDaemonIncarnationForPidRecord(
      exactIncarnation.identity,
      this.pidRecord
    )
    const cachedHasLinux =
      process.platform !== 'linux' ||
      Boolean(cachedIncarnation.linuxStartTicks && cachedIncarnation.bootId)
    if (
      cachedHasLinux &&
      (cachedIncarnation.launchSocketPath || cachedIncarnation.launchTokenPath)
    ) {
      return cachedIncarnation
    }
    const pidRecord = await this.readMatchingPidRecord(exactIncarnation.identity)
    if (pidRecord) {
      this.pidRecord = pidRecord
      return exactDaemonIncarnationForPidRecord(exactIncarnation.identity, pidRecord)
    }
    return cachedHasLinux ? cachedIncarnation : exactIncarnation
  }

  protected cacheExactDaemonIncarnation(exactIncarnation: ExactDaemonIncarnation | null): void {
    if (
      exactIncarnation &&
      this.lastAuthenticatedIdentity &&
      sameEndpointIdentity(exactIncarnation.identity, this.lastAuthenticatedIdentity)
    ) {
      this.exactDaemonIncarnation = exactIncarnation
    }
  }

  protected async readMatchingPidRecord(
    identity: DaemonEndpointIdentity
  ): Promise<ParsedDaemonPid | null> {
    if (!this.pidPath) {
      return null
    }
    try {
      const parsed = parseDaemonPidFile(await readFile(this.pidPath, 'utf8'))
      return parsed?.pid === identity.pid &&
        parsed.startedAtMs === identity.startedAtMs &&
        parsed.launchNonce === identity.launchNonce
        ? parsed
        : null
    } catch {
      return null
    }
  }

  protected observeAuditFailure(
    trigger: Exclude<DaemonAuditTrigger, 'inventory_answered'>,
    exactIncarnation = this.exactDaemonIncarnation,
    additionalEvidenceSources: readonly DaemonEvidenceSource[] = [],
    endpointGoneProof?: 'windows_named_pipe_missing'
  ): void {
    void this.resolveExactDaemonIncarnation(exactIncarnation)
      .then((resolvedIncarnation) => {
        this.cacheExactDaemonIncarnation(resolvedIncarnation)
        return classifyDaemonAuditFailure(this.auditContext, trigger, resolvedIncarnation, {
          additionalEvidenceSources,
          endpointGoneProof
        })
      })
      .then((observation) => this.publishAuditObservation(observation))
      .catch(() => {})
  }

  protected publishAuditObservation(observation: DaemonAuditObservation): void {
    this.lastAuditObservation = observation
    this.trackAuditEligibility(observation)
    notifyDaemonAuditListeners(this.auditObservationListeners, observation)
  }

  protected resyncBackgroundedSessions(): void {
    for (const id of this.backgroundedSessionIds) {
      this.client.notify('setSessionBackground', { sessionId: id, background: true })
    }
  }

  getLatestObservedDaemonIdentity = (): DaemonEndpointIdentity | null =>
    this.client.getDaemonIdentity() ??
    this.client.getLastHelloDaemonIdentity() ??
    this.getLastAuthenticatedDaemonIdentity()

  protected flushOwedProducerResumes(): void {
    if (this.producerResumesOwedOnReconnect.size === 0) {
      return
    }
    for (const id of this.producerResumesOwedOnReconnect) {
      // Unknown-session resumes are harmless; a paused survivor otherwise waits for its failsafe.
      this.client.notify('resumePty', { sessionId: id })
    }
    this.producerResumesOwedOnReconnect.clear()
  }
}

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createDaemonAuditEligibilityTracker } from '../../observability/daemon-audit-eligibility-event'
import {
  classifyDaemonAuditFailure,
  recordAuthenticatedInventory,
  type DaemonAuditContext,
  type DaemonAuditObservation
} from '../../observability/daemon-audit-classifier'
import type {
  DaemonAuditTrigger,
  DaemonEvidenceSource
} from '#shared/terminal/daemon/daemon-audit-eligibility'
import {
  exactDaemonIncarnationForPidRecord,
  sameEndpointIdentity
} from '../../endpoint/identity/daemon-endpoint-incarnation'
import type { ExactDaemonIncarnation } from '../../endpoint/identity/daemon-incarnation-evidence-types'
import {
  parseDaemonPidFile,
  type ParsedDaemonPid
} from '../../endpoint/identity/daemon-pid-file-parse'
import {
  notifyDaemonAuditListeners,
  removeDaemonListener
} from '../../observability/daemon-listener-registry'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { DaemonIdentityChangeEvent } from './daemon-pty-adapter-options'

type IdentityAuditParts = {
  client: Pick<
    DaemonClient,
    'getDaemonIdentity' | 'hasObservedAuthenticatedDisconnect' | 'socketPath' | 'tokenPath'
  >
  pidPath: string | null
  auditContext: Omit<DaemonAuditContext, 'endpoint'>
  /** Runs once a different daemon answers, before anyone else learns of it. */
  onDaemonReplaced: () => void
}

/** Which daemon this adapter last reached, and the evidence left when it stops answering. */
export class DaemonPtyIdentityAudit {
  private lastAuthenticatedIdentity: DaemonEndpointIdentity | null = null
  private exactDaemonIncarnation: ExactDaemonIncarnation | null = null
  private lastAuditObservation: DaemonAuditObservation | null = null
  private readonly trackAuditEligibility = createDaemonAuditEligibilityTracker()
  private readonly auditObservationListeners: ((observation: DaemonAuditObservation) => void)[] = []
  private readonly identityChangeListeners: ((event: DaemonIdentityChangeEvent) => void)[] = []

  constructor(
    private readonly parts: IdentityAuditParts,
    private pidRecord: ParsedDaemonPid | null
  ) {}

  getLastAuthenticatedDaemonIdentity = (): DaemonEndpointIdentity | null =>
    this.lastAuthenticatedIdentity ? { ...this.lastAuthenticatedIdentity } : null
  getLastAuditObservation = (): DaemonAuditObservation | null => this.lastAuditObservation

  onDaemonIdentityChanged(listener: (event: DaemonIdentityChangeEvent) => void): () => void {
    this.identityChangeListeners.push(listener)
    return () => removeDaemonListener(this.identityChangeListeners, listener)
  }

  onAuditEligibilityObservation(
    listener: (observation: DaemonAuditObservation) => void
  ): () => void {
    this.auditObservationListeners.push(listener)
    return () => removeDaemonListener(this.auditObservationListeners, listener)
  }

  dropListeners(): void {
    this.auditObservationListeners.length = this.identityChangeListeners.length = 0
  }

  recordAuthenticatedIdentity(): void {
    const current = this.parts.client.getDaemonIdentity()
    if (!current) {
      return
    }
    const previous = this.lastAuthenticatedIdentity
    if (previous && sameEndpointIdentity(previous, current)) {
      return
    }
    if (previous) {
      // Recheck capabilities for each incarnation: the replacement may support them.
      this.parts.onDaemonReplaced()
    }
    this.lastAuthenticatedIdentity = { ...current }
    this.exactDaemonIncarnation = exactDaemonIncarnationForPidRecord(current, this.pidRecord)
    if (!previous) {
      return
    }
    const event = { previous: { ...previous }, current: { ...current } }
    notifyDaemonAuditListeners(this.identityChangeListeners, event)
  }

  private async resolveExactDaemonIncarnation(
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

  private cacheExactDaemonIncarnation(exactIncarnation: ExactDaemonIncarnation | null): void {
    if (
      exactIncarnation &&
      this.lastAuthenticatedIdentity &&
      sameEndpointIdentity(exactIncarnation.identity, this.lastAuthenticatedIdentity)
    ) {
      this.exactDaemonIncarnation = exactIncarnation
    }
  }

  private async readMatchingPidRecord(
    identity: DaemonEndpointIdentity
  ): Promise<ParsedDaemonPid | null> {
    if (!this.parts.pidPath) {
      return null
    }
    try {
      const parsed = parseDaemonPidFile(await readFile(this.parts.pidPath, 'utf8'))
      return parsed?.pid === identity.pid &&
        parsed.startedAtMs === identity.startedAtMs &&
        parsed.launchNonce === identity.launchNonce
        ? parsed
        : null
    } catch {
      return null
    }
  }

  // Token reads no longer throw; check absence explicitly after an authenticated disconnect.
  isRetiredEndpointTokenMissing(): boolean {
    return (
      this.parts.client.hasObservedAuthenticatedDisconnect() &&
      !existsSync(this.parts.client.tokenPath)
    )
  }

  observeAuditFailure(
    trigger: Exclude<DaemonAuditTrigger, 'inventory_answered'>,
    additionalEvidenceSources: readonly DaemonEvidenceSource[] = [],
    endpointGoneProof?: 'windows_named_pipe_missing'
  ): void {
    // Taken before the lookup: a respawn meanwhile may move the socket away from this incarnation.
    const context = this.auditContext()
    void this.resolveExactDaemonIncarnation(this.exactDaemonIncarnation)
      .then((resolvedIncarnation) => {
        this.cacheExactDaemonIncarnation(resolvedIncarnation)
        return classifyDaemonAuditFailure(context, trigger, resolvedIncarnation, {
          additionalEvidenceSources,
          endpointGoneProof
        })
      })
      .then((observation) => this.publishAuditObservation(observation))
      .catch(() => {})
  }

  observeInventoryAnswered(): void {
    this.publishAuditObservation(
      recordAuthenticatedInventory(this.auditContext(), this.exactDaemonIncarnation)
    )
  }

  /** Read per observation: a respawned daemon's socket may have moved. */
  private auditContext(): DaemonAuditContext {
    return { ...this.parts.auditContext, endpoint: this.parts.client.socketPath }
  }

  private publishAuditObservation(observation: DaemonAuditObservation): void {
    this.lastAuditObservation = observation
    this.trackAuditEligibility(observation)
    notifyDaemonAuditListeners(this.auditObservationListeners, observation)
  }
}

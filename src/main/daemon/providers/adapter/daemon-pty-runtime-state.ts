import { trackDaemonConnectionOrdinal } from './daemon-connection-ordinal'
import { StaleBundleRecheck } from './stale-bundle-recheck'
import { DaemonClient } from '../../transport/client/daemon-client'
import { DaemonPtyInputClosedIncarnations } from './daemon-pty-input-closed-incarnations'
import { DaemonPtyInventoryObservation } from './daemon-pty-inventory-observation'
import { createDaemonAuditEligibilityTracker } from '../../observability/daemon-audit-eligibility-event'
import type {
  DaemonAuditContext,
  DaemonAuditObservation
} from '../../observability/daemon-audit-classifier'
import type {
  DaemonAuditTrigger,
  DaemonEvidenceSource
} from '../../../../shared/terminal/daemon/daemon-audit-eligibility'
import { CheckpointSessionQueue } from '../checkpointing/daemon-checkpoint-session-queue'
import {
  SNAPSHOT_SERIALIZER_FIDELITY_DAEMON_PROTOCOL_VERSION,
  AGENT_SESSION_CLAIM_DAEMON_PROTOCOL_VERSION,
  AGENT_SESSION_CREATE_OPERATION_DAEMON_PROTOCOL_VERSION,
  GIT_CREDENTIAL_GUARD_HOST_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  supportsMode2031UnsubscribeFact,
  supportsPtyStartupIngress
} from '../../protocol/daemon-protocol-version'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'

import type { ExactDaemonIncarnation } from '../../endpoint/identity/daemon-incarnation-evidence-types'
import { readDaemonPidRecord } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { removeDaemonListener } from '../../observability/daemon-listener-registry'
import type { ParsedDaemonPid } from '../../endpoint/identity/daemon-pid-file-parse'

import type { TakePendingOutputResult } from '../../protocol/daemon-rpc-contract'
import { ColdRestorePayloadCache } from '../../history/restoration/cold-restore-payload-cache'
import { HistoryManager } from '../../history/storage/history-manager'
import type { HistoryCheckpointResult } from '../../history/storage/terminal-history-manager-options'
import type { HistoryRecoveryFreeze } from '../../history/storage/terminal-history-recovery-quarantine'
import { HistoryReader } from '../../history/restoration/history-reader'
import type {
  PtyBackgroundStreamEvent,
  PtyWriteUnavailableEvent
} from '../../../providers/pty/events'
import type {
  DaemonPtyRouterDataEvent,
  DaemonPtyRouterExitEvent
} from '../../protocol/daemon-pty-router-events'
import type { ReadRunningWslDistros } from '../wsl/daemon-wsl-bridge-exit'
import { WslBridgeBootIdentity } from '../wsl/daemon-wsl-bridge-boot-identity'

import type { DaemonPtyAdapterOptions } from './daemon-pty-adapter-options'

export type PendingDaemonSpawnOperation = {
  exitsBySessionId: Map<string, Omit<DaemonPtyRouterExitEvent, 'id'>[]>
  ignoredExitIncarnationIds: Set<string>
  ignoreNextExit: boolean
}

export type HistoryRecoveryContext = {
  freeze: HistoryRecoveryFreeze | null
  unreadableSessionId: string | null
  identityChanged: boolean
}

export type SnapshotCheckpointResult = {
  checkpoint: HistoryCheckpointResult | 'uncaptured'
  snapshot: NonNullable<TakePendingOutputResult['snapshot']> | null
}

/** A session checkpoint pass's settled outcome; 'deferred' passes stay dirty for a later retry. */
export type SessionCheckpointOutcome = 'done' | 'deferred' | 'unavailable' | 'uncaptured'

export type DaemonIdentityChangeEvent = {
  previous: DaemonEndpointIdentity
  current: DaemonEndpointIdentity
}

export type DaemonIdleRetirementResult =
  | { state: 'retiring' }
  | { state: 'busy'; liveSessions: number | null; admissionReopened?: true }
  | { state: 'unsupported' }
  | { state: 'unverifiable' }

export abstract class DaemonPtyRuntimeState {
  protected readonly readRunningWslDistros: ReadRunningWslDistros | undefined
  protected readonly wslBridgeBootIdentity: WslBridgeBootIdentity
  readonly protocolVersion: number
  protected socketPath: string
  protected tokenPath: string
  protected pidPath: string | null
  protected pidRecord: ParsedDaemonPid | null
  protected client: DaemonClient
  protected auditContext: DaemonAuditContext
  protected lastAuthenticatedIdentity: DaemonEndpointIdentity | null = null
  protected exactDaemonIncarnation: ExactDaemonIncarnation | null = null
  protected lastAuditObservation: DaemonAuditObservation | null = null
  protected readonly trackAuditEligibility = createDaemonAuditEligibilityTracker()
  protected auditObservationListeners: ((observation: DaemonAuditObservation) => void)[] = []
  protected identityChangeListeners: ((event: DaemonIdentityChangeEvent) => void)[] = []
  protected historyManager: HistoryManager | null
  protected historyReader: HistoryReader | null
  protected respawnFn: DaemonPtyAdapterOptions['respawn'] | null
  protected onAuthenticatedIdentity: DaemonPtyAdapterOptions['onAuthenticatedIdentity'] | null
  protected onIdleRetirementAccepted: DaemonPtyAdapterOptions['onIdleRetirementAccepted'] | null
  protected runtimeDir: string | null
  protected packagedAppVersion: string | null
  protected pendingRespawnAdoptionRelease: (() => void) | null = null
  protected respawnAdoptionClosed = false
  protected permanentlyClosed = false
  protected clientDisconnectedForTeardown = false
  protected idleRetirementAdmissionClosed = false
  protected idleRetirementState: 'open' | 'checking' | 'retiring' | 'unverifiable' = 'open'
  protected respawnPromise: Promise<void> | null = null
  protected staleBundleReplacementPromise: Promise<void> | null = null
  protected readonly staleBundleRecheck = new StaleBundleRecheck()
  protected writeRecoveryPromise: Promise<void> | null = null
  protected writeRecoveryAttempted = false
  protected dataListeners: ((payload: DaemonPtyRouterDataEvent) => void)[] = []
  protected exitListeners: ((payload: DaemonPtyRouterExitEvent) => void)[] = []
  protected backgroundStreamListeners: ((payload: PtyBackgroundStreamEvent) => void)[] = []
  protected writeUnavailableListeners: ((payload: PtyWriteUnavailableEvent) => void)[] = []
  protected removeEventListener: (() => void) | null = null
  protected initialCwds = new Map<string, string>()
  protected wslDistrosBySessionId = new Map<string, string>()
  /** Bridge sessions this adapter turned into host loss; only their later close may find them gone. */
  protected readonly hostLossSessionIds = new Set<string>()
  /** ORCA_PANE_KEY a WSL session was spawned with; its shell's folder is read by it at Sleep. */
  protected wslPaneKeysBySessionId = new Map<string, string>()
  /** A WSL bridge shell's folder read before a final checkpoint (Sleep or quit); that checkpoint keeps it. */
  protected probedShellCwds = new Map<string, string>()
  /** Quit's whole wait for bridge shell folders; a slow distro must not hold up quitting. */
  protected quitWslCwdBudgetMs = 1_000
  protected killedSessionTombstones = new Map<string, number>()
  protected sleepRestoreSessionIds = new Set<string>()
  protected coldRestoreCache = new ColdRestorePayloadCache(undefined, (sessionId) => {
    this.sleepRestoreSessionIds.delete(sessionId)
  })
  protected activeSessionIds = new Set<string>()
  protected getSizeUnsupported = false
  protected focusLossReportRejected = false
  protected sessionsAwaitingDaemonRecovery = new Set<string>()
  protected sessionIncarnations = new Map<string, string>()
  protected readonly ptyInventory = new DaemonPtyInventoryObservation(
    this.activeSessionIds,
    this.sessionIncarnations
  )
  protected inputClosedIncarnations = new DaemonPtyInputClosedIncarnations()
  protected pendingSpawnOperationsBySessionId = new Map<string, Set<PendingDaemonSpawnOperation>>()
  protected pendingClaimSpawnOperations = new Set<PendingDaemonSpawnOperation>()
  protected historySpawnLocks = new Map<string, Promise<void>>()
  protected dirtySessionVersions = new Map<string, number>()
  protected sessionsNeedingFullCheckpoint = new Set<string>()
  protected sessionsNeedingLiveCheckpoint = new Set<string>()
  protected sessionsNeedingContinuityCheckpoint = new Set<string>()
  protected checkpointTimer: ReturnType<typeof setTimeout> | null = null
  protected checkpointInFlight: Promise<void> | null = null
  protected checkpointQueue = new CheckpointSessionQueue()
  protected nonFinalCheckpointAdmissionSessionIds = new Set<string>()
  protected nonFinalAdmissionDeniedSessionIds = new Set<string>()
  protected nonFinalGlobalAdmissionWarningActive = false
  protected overlayDeadlineWarnedSessionIds = new Set<string>()
  protected periodicDeadlineWarnedSessionIds = new Set<string>()
  protected keepHistoryShutdowns = new Set<Promise<void>>()
  protected disconnectOnlyPromise: Promise<void> | null = null
  protected supportsCheckpoints: boolean
  protected supportsIncrementalCheckpoints: boolean
  protected supportsProducerFlowControl: boolean
  protected supportsAuthoritativeBufferSnapshots: boolean
  protected supportsStartupIngress: boolean
  protected pausedProducerSessionIds = new Set<string>()
  protected backgroundedSessionIds = new Set<string>()
  protected producerResumesOwedOnReconnect = new Set<string>()
  protected readonly removeRuntimeDisconnectListener: () => void
  protected static CHECKPOINT_INTERVAL_MS = 5_000
  protected static PERIODIC_CHECKPOINT_DEADLINE_MS = 15_000
  protected static MAX_CONCURRENT_CHECKPOINTS = 4
  protected static FULL_CHECKPOINT_COOLDOWN_MS = 45_000
  protected lastFullCheckpointAt = new Map<string, number>()

  protected abstract observeAuditFailure(
    trigger: Exclude<DaemonAuditTrigger, 'inventory_answered'>,
    exactIncarnation?: ExactDaemonIncarnation | null,
    additionalEvidenceSources?: readonly DaemonEvidenceSource[],
    endpointGoneProof?: 'windows_named_pipe_missing'
  ): void
  protected abstract clearSessionAwaitingDaemonRecovery(sessionId: string): void
  protected abstract stopCheckpointTimerIfIdle(): void

  protected clearExitedSessionState(
    sessionId: string,
    exitCode: number,
    expectedIncarnationId?: string,
    // Host loss leaves history unended, so the pane can still cold-restore (as after a crash).
    { closeHistory = true }: { closeHistory?: boolean } = {}
  ): void {
    if (!this.ptyInventory.retire(sessionId, expectedIncarnationId)) {
      return
    }
    this.activeSessionIds.delete(sessionId)
    this.inputClosedIncarnations.delete(sessionId)
    this.clearSessionAwaitingDaemonRecovery(sessionId)
    this.dirtySessionVersions.delete(sessionId)
    this.pausedProducerSessionIds.delete(sessionId)
    this.producerResumesOwedOnReconnect.delete(sessionId)
    this.backgroundedSessionIds.delete(sessionId)
    if (!this.sleepRestoreSessionIds.has(sessionId)) {
      this.coldRestoreCache.delete(sessionId)
    }
    this.sessionsNeedingFullCheckpoint.delete(sessionId)
    this.sessionsNeedingLiveCheckpoint.delete(sessionId)
    this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
    this.overlayDeadlineWarnedSessionIds.delete(sessionId)
    this.periodicDeadlineWarnedSessionIds.delete(sessionId)
    this.nonFinalAdmissionDeniedSessionIds.delete(sessionId)
    this.lastFullCheckpointAt.delete(sessionId)
    this.stopCheckpointTimerIfIdle()
    if (this.historyManager && closeHistory) {
      void this.historyManager
        .closeSession(sessionId, exitCode)
        .catch((error) => console.warn('[history] closeSession failed:', sessionId, error))
    }
    this.initialCwds.delete(sessionId)
    this.wslDistrosBySessionId.delete(sessionId)
    this.wslBridgeBootIdentity.forget(sessionId)
    this.wslPaneKeysBySessionId.delete(sessionId)
    this.sessionIncarnations.delete(sessionId)
  }

  constructor(opts: DaemonPtyAdapterOptions) {
    this.protocolVersion = opts.protocolVersion ?? PROTOCOL_VERSION
    this.socketPath = opts.socketPath
    this.tokenPath = opts.tokenPath
    this.pidPath = opts.pidPath ?? null
    this.pidRecord = readDaemonPidRecord(this.pidPath)
    this.auditContext = {
      protocolGeneration: this.protocolVersion,
      provider: 'local-daemon',
      endpoint: opts.socketPath,
      tokenPath: opts.tokenPath,
      endpointKind: process.platform === 'win32' ? 'windows-named-pipe' : 'unix-socket',
      profileScope: opts.profileScope ?? ''
    }
    this.client = new DaemonClient({
      socketPath: opts.socketPath,
      tokenPath: opts.tokenPath,
      protocolVersion: opts.protocolVersion
    })
    const client = this.client
    this.historyManager = opts.historyPath
      ? new HistoryManager(opts.historyPath, { resizeModel: () => client.getDaemonResizeModel() })
      : null
    this.historyReader = opts.historyPath ? new HistoryReader(opts.historyPath) : null
    this.respawnFn = opts.respawn ?? null
    this.onAuthenticatedIdentity = opts.onAuthenticatedIdentity ?? null
    this.onIdleRetirementAccepted = opts.onIdleRetirementAccepted ?? null
    this.readRunningWslDistros = opts.readRunningWslDistros
    this.wslBridgeBootIdentity = opts.wslBridgeBootIdentity ?? new WslBridgeBootIdentity()
    this.runtimeDir = opts.runtimeDir ?? opts.profileScope ?? null
    this.packagedAppVersion = opts.packagedAppVersion ?? null
    this.supportsCheckpoints = this.protocolVersion >= 4
    this.supportsIncrementalCheckpoints = this.protocolVersion >= 13
    this.supportsProducerFlowControl = this.protocolVersion >= 19
    this.supportsAuthoritativeBufferSnapshots =
      this.protocolVersion >= SNAPSHOT_SERIALIZER_FIDELITY_DAEMON_PROTOCOL_VERSION
    this.supportsStartupIngress = supportsPtyStartupIngress(this.protocolVersion)
    trackDaemonConnectionOrdinal(this.client)
    const removeConnect = this.client.connectedListeners.add(() => {
      const identity = this.client.getDaemonIdentity()
      if (identity) {
        this.onAuthenticatedIdentity?.(identity)
      }
    })
    const removeDisconnect = this.client.onDisconnected(() => {
      this.ptyInventory.reset()
      if (!this.respawnAdoptionClosed) {
        this.writeRecoveryAttempted = false
        for (const id of this.activeSessionIds) {
          this.sessionsAwaitingDaemonRecovery.add(id)
        }
      }
      for (const id of this.pausedProducerSessionIds) {
        this.producerResumesOwedOnReconnect.add(id)
      }
      this.pausedProducerSessionIds.clear()
      this.observeAuditFailure('transport_closed')
    })
    this.removeRuntimeDisconnectListener = () => {
      removeConnect()
      removeDisconnect()
    }
  }

  supportsGitCredentialGuardHost = (): boolean =>
    this.protocolVersion >= GIT_CREDENTIAL_GUARD_HOST_PROTOCOL_VERSION
  canProvideAuthoritativeBufferSnapshot = (id: string): boolean =>
    this.supportsAuthoritativeBufferSnapshots && this.activeSessionIds.has(id)
  protected get canDelegateBackgroundToDaemon(): boolean {
    return (
      this.supportsAuthoritativeBufferSnapshots &&
      supportsMode2031UnsubscribeFact(this.protocolVersion)
    )
  }
  getHistoryManager = (): HistoryManager | null => this.historyManager
  getLastAuthenticatedDaemonIdentity = (): DaemonEndpointIdentity | null =>
    this.lastAuthenticatedIdentity ? { ...this.lastAuthenticatedIdentity } : null
  isPermanentlyClosed = (): boolean => this.permanentlyClosed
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
  supportsAgentSessionClaims = (): boolean =>
    this.protocolVersion >= AGENT_SESSION_CLAIM_DAEMON_PROTOCOL_VERSION
  providesAgentSessionOwnerListings = (_ptyId: string): boolean => this.supportsAgentSessionClaims()
  supportsAgentSessionCreateOperations = (): boolean =>
    this.protocolVersion >= AGENT_SESSION_CREATE_OPERATION_DAEMON_PROTOCOL_VERSION
}

import type {
  IdleRegionalRehomeCommit,
  IdleRegionalRehomeResult
} from '@orca-cloud/relay-contract/idle-regional-rehome'
import type WebSocket from 'ws'
import type { AssignmentLeaseShadow } from '../assignment/assignment-lease-shadow.js'
import type { RelayAssignmentStore } from '../assignment/assignment-store.js'
import type { RelayTokenClaims } from '../authentication/relay-token-verifier.js'
import type {
  DemoteRequest,
  ReserveOutcome,
  ReserveRequest
} from '../cell/reservations/cell-reserve-contract.js'
import type { CellSeatFeedPage } from '../cell/seats/cell-seat-log.js'
import type { RelayConfig } from '../config.js'
import type { RelayCredentialStore } from '../credentials/credential-store.js'
import { PhoneConnectionLog } from '../observability/phone-connection-log.js'
import type { RelayRuntimeObserver } from '../observability/relay-runtime-observer.js'
import { HostCloseReasonMemory } from './host-close-reason-memory.js'
import {
  type CellReserveAdmission,
  inReserveMode,
  phonePathEffective
} from './host-session/cell-reserve-admission.js'
import { ControlActivations } from './host-session/control-activations.js'
import { ControlCommands, type VerifyRelayToken } from './host-session/control-commands.js'
import { ControlHeartbeats } from './host-session/control-heartbeats.js'
import { ControlReregistration } from './host-session/control-reregistration.js'
import { ControlSockets } from './host-session/control-sockets.js'
import { HostCapabilities } from './host-session/host-capabilities.js'
import { HostDataAttachments } from './host-session/host-data-attachments.js'
import {
  HostDrains,
  type RegionalHostDrain,
  type RegionalHostDrainOutcome
} from './host-session/host-drains.js'
import { HostProofs } from './host-session/host-proofs.js'
import { HostSeats } from './host-session/host-seats.js'
import type { HostSession } from './host-session/host-session.js'
import type { HostSessionContext, RelayIdentityKey } from './host-session/host-session-context.js'
import { HostSessions } from './host-session/host-sessions.js'
import { IdleCutovers, type IdleRehomeRequest } from './host-session/idle-cutovers.js'
import { type EarlyPhoneFrames, PendingConnections } from './host-session/pending-connections.js'
import { PhoneAccepts } from './host-session/phone-accepts.js'
import { PhoneConfirmations } from './host-session/phone-confirmations.js'
import { ReserveSeating } from './host-session/reserve-seating.js'
import { SeatDemotions, type SeatDemotionOutcome } from './host-session/seat-demotions.js'
import { SeatDriftRepair } from './host-session/seat-drift-repair.js'
import type { PendingHostDataReservation } from './relay-connection-ledger.js'
import type { ProcessQueuedByteBudget } from './splice-forwarder.js'

type HostSessionRegistryOptions = {
  config: RelayConfig
  verifyRelayToken: VerifyRelayToken
  store: RelayCredentialStore
  assignments: RelayAssignmentStore
  queuedByteBudget: ProcessQueuedByteBudget
  observer: RelayRuntimeObserver
  now?: () => number
  random?: () => number
  cellIncarnation?: string
  assignmentLeaseShadow?: AssignmentLeaseShadow
  reserveAdmission?: CellReserveAdmission
}

// The hosts connected to this process and their phones: builds the owners in `host-session/`
// and hands each call to the one it concerns.
export class HostSessionRegistry {
  private readonly context: HostSessionContext
  private readonly sessions = new HostSessions()
  private readonly seats: HostSeats
  private readonly driftRepair: SeatDriftRepair
  private readonly drains: HostDrains
  private readonly demotions: SeatDemotions
  private readonly reserveSeating: ReserveSeating
  private readonly reregistration: ControlReregistration
  private readonly idleCutovers: IdleCutovers
  private readonly proofs: HostProofs
  private readonly phoneAccepts: PhoneAccepts
  private readonly hostData: HostDataAttachments

  constructor({
    config,
    verifyRelayToken,
    store,
    assignments,
    queuedByteBudget,
    observer,
    now = Date.now,
    random = Math.random,
    cellIncarnation,
    assignmentLeaseShadow,
    reserveAdmission
  }: HostSessionRegistryOptions) {
    const context: HostSessionContext = {
      config,
      store,
      assignments,
      observer,
      now,
      cellIncarnation,
      reserveAdmission
    }
    this.context = context
    const { sessions } = this
    // Outlive 30s orphan grace so phones can explain a signed-out host’s absence minutes later.
    const closeReasons = new HostCloseReasonMemory(now)
    const capabilities = new HostCapabilities()
    const phoneLog = new PhoneConnectionLog(config.cellId)
    const pending = new PendingConnections(context, capabilities, phoneLog)
    const seats = new HostSeats(now)
    const driftRepair = new SeatDriftRepair(context, sessions, seats)
    const drains = new HostDrains(context, sessions, seats, pending)
    const demotions = new SeatDemotions(context, sessions, seats, driftRepair, drains)
    const reserveSeating = new ReserveSeating(context, seats, demotions, drains)
    const idleCutovers = new IdleCutovers(context, sessions, capabilities, drains)
    const confirmations = new PhoneConfirmations(context, phoneLog)
    const controlSockets = new ControlSockets(
      context,
      sessions,
      capabilities,
      closeReasons,
      seats,
      demotions,
      pending,
      new ControlHeartbeats(context, sessions, seats),
      new ControlCommands(context, verifyRelayToken, idleCutovers, seats, confirmations)
    )
    const activations = new ControlActivations(
      context,
      random,
      sessions,
      capabilities,
      closeReasons,
      idleCutovers,
      drains,
      seats,
      demotions,
      pending,
      controlSockets
    )
    this.seats = seats
    this.driftRepair = driftRepair
    this.drains = drains
    this.demotions = demotions
    this.reserveSeating = reserveSeating
    this.reregistration = new ControlReregistration(context, sessions, capabilities)
    this.idleCutovers = idleCutovers
    this.proofs = new HostProofs(
      context,
      assignmentLeaseShadow,
      sessions,
      capabilities,
      idleCutovers,
      drains,
      reserveSeating,
      activations
    )
    this.phoneAccepts = new PhoneAccepts(
      context,
      sessions,
      closeReasons,
      idleCutovers,
      drains,
      demotions,
      pending,
      phoneLog
    )
    this.hostData = new HostDataAttachments(
      context,
      queuedByteBudget,
      sessions,
      idleCutovers,
      drains,
      pending,
      confirmations
    )
  }

  get(identity: RelayIdentityKey): HostSession | null {
    return this.sessions.get(identity)
  }

  hasActiveControl(identity: RelayIdentityKey): boolean {
    return this.sessions.hasActiveControl(identity)
  }

  runtimeCounts(): { controls: number; splices: number; pendingSplices: number } {
    return this.sessions.counts()
  }

  inReserveMode(): boolean {
    return inReserveMode(this.context)
  }

  phonePathEffective(): 'db' | 'memory' {
    return phonePathEffective(this.context)
  }

  acceptControl(
    socket: WebSocket,
    identity: RelayTokenClaims,
    connectionInclusionWatermark?: number,
    hostCapabilities?: ReadonlySet<string>,
    assignmentLease?: string
  ): void {
    this.proofs.accept(
      socket,
      identity,
      connectionInclusionWatermark,
      hostCapabilities,
      assignmentLease
    )
  }

  acceptClient(
    socket: WebSocket,
    hostId: string,
    credential: string,
    capacityReservation?: PendingHostDataReservation,
    early?: EarlyPhoneFrames
  ): Promise<void> {
    return this.phoneAccepts.accept({ socket, hostId, credential, capacityReservation, early })
  }

  canAttachHostDataEarly(
    connId: string,
    connTicket: string,
    generation: number,
    earlyE2eeReady: string | null
  ): { ok: boolean; forwardE2eeReady: boolean } {
    return this.hostData.canAttachEarly(connId, connTicket, generation, earlyE2eeReady)
  }

  acceptHostData(
    socket: WebSocket,
    connId: string,
    connTicket: string,
    generation: number,
    earlyE2eeReady?: string | null,
    attachedByUpgrade = false
  ): Promise<boolean> {
    return this.hostData.attach({
      socket,
      connId,
      connTicket,
      generation,
      earlyE2eeReady,
      attachedByUpgrade
    })
  }

  drain(graceMs: number, options: { paceWindowMs?: number } = {}): void {
    this.drains.drainCell(graceMs, options)
  }

  drainHost(input: RegionalHostDrain): RegionalHostDrainOutcome {
    return this.drains.drainHost(input)
  }

  isDraining(): boolean {
    return this.drains.isCellDraining()
  }

  idleRehome(
    input: IdleRehomeRequest,
    commit: () => Promise<IdleRegionalRehomeCommit>,
    reconcile: () => Promise<'committed' | 'not-committed' | 'stale'>
  ): Promise<IdleRegionalRehomeResult> {
    return this.idleCutovers.rehome(input, commit, reconcile)
  }

  reserveCounts(): ReturnType<ReserveSeating['counts']> {
    return this.reserveSeating.counts()
  }

  reserve(request: ReserveRequest): ReserveOutcome[] {
    return this.reserveSeating.reserve(request)
  }

  reserveAdmissionFor(identity: RelayIdentityKey): 'booked' | 'seated' | null {
    return this.reserveSeating.admissionFor(identity)
  }

  demote(request: DemoteRequest): SeatDemotionOutcome {
    return this.demotions.demote(request)
  }

  reregisterMemoryControls(): number {
    return this.reregistration.start()
  }

  reregistrationPending(): number {
    return this.reregistration.pending()
  }

  seatFeed(sinceSeq: number | null): CellSeatFeedPage {
    this.driftRepair.sweep()
    return this.seats.read(sinceSeq)
  }
}

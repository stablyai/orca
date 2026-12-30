import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import { RELAY_DEFAULT_REGION, type RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import { AuthRefreshSchema, DeviceRevokeSchema, HostChallengeAckSchema, HostHelloSchema, InviteCreateSchema, MAX_EARLY_E2EE_HEADER_BYTES, RELAY_HOST_CAPABILITY_EARLY_E2EE_HELLO, RELAY_HOST_CAPABILITY_PENDING_CONN_DETAILS, RELAY_HOST_CAPABILITY_IDLE_REGIONAL_REHOME } from '@orca-cloud/relay-contract/control-messages'
import { buildHostChallengePlaintext, buildHostProofMacInput, buildHostProofTranscript } from '@orca-cloud/relay-contract/host-proof-transcript'
import { CONTROL_CONTINUITY_LIMITS } from '@orca-cloud/relay-contract/control-continuity'
import { DeviceCredentialInstallSchema, DeviceCredentialInstallStatusSchema, DeviceResumeConfirmSchema } from '@orca-cloud/relay-contract/credential-messages'
import { RELAY_PROTOCOL_LIMITS } from '@orca-cloud/relay-contract/protocol-limits'
import { RELAY_CLOSE_CODE, RELAY_PHONE_CLOSE_REASON, type RelayPhoneCloseReason } from '@orca-cloud/relay-contract/close-codes'
import type { IdleRegionalRehomeCommit, IdleRegionalRehomeDeferReason, IdleRegionalRehomeResult } from '@orca-cloud/relay-contract/idle-regional-rehome'
import type { RelayHostCloseReason } from '@orca-cloud/relay-contract/host-close-reason'
import nacl from 'tweetnacl'
import type WebSocket from 'ws'
import type { RawData } from 'ws'
import type { RelayConfig } from '../config.js'
import type { AssignmentLeaseClass } from '../assignment/assignment-lease.js'
import type { AssignmentLeaseShadow } from '../assignment/assignment-lease-shadow.js'
import type { RelayAssignmentStore } from '../assignment/assignment-store.js'
import type { CellAdmitMode, CellReserveBook } from '../cell/reservations/cell-reserve-book.js'
import type { DemoteRequest, ReserveOutcome, ReserveRequest } from '../cell/reservations/cell-reserve-contract.js'
import { SeatDriftConfirmation, unbackedSeatReason, type UnbackedSeatReason } from '../cell/seats/cell-seat-drift.js'
import { CellSeatLog, type CellSeat, type CellSeatChange, type CellSeatFeedPage } from '../cell/seats/cell-seat-log.js'
import { isRelayDatabaseTransientError } from '../database/database.js'
import { printableCloseReason } from './control-close-reason-text.js'
import { ControlRenewalBatch } from '../control-leases/control-renewal-batch.js'
import { INVITE_BUSY, RelayStoreError, type RelayCredentialStore, type CredentialReservation } from '../credentials/credential-store.js'
import { HostCloseReasonMemory } from './host-close-reason-memory.js'
import { MemoryResumeConfirmations } from '../credentials/memory-resume-confirmations.js'
import { PhoneConnectionLog, type PhoneDatabaseCause } from '../observability/phone-connection-log.js'
import {
  postProofCloseCause,
  PostProofCloseLog,
  type PostProofCloseCause
} from '../observability/post-proof-close-log.js'
import { describeRelayFailure, relayErrorSlug } from '../observability/relay-error-redaction.js'
import { relayHostLogDigest } from '../observability/relay-host-log-digest.js'
import type { RelayTokenClaims } from '../authentication/relay-token-verifier.js'
import {
  percentile,
  type HostPreAuthOutcome,
  type HostPreAuthPath,
  type RelayClientAcceptStage,
  type RelayClientAcceptTimedStage,
  type RelayRuntimeObserver
} from '../observability/relay-observability.js'
import type { PendingHostDataReservation } from './relay-connection-ledger.js'
import { closeRelayWebSocket } from './relay-websocket-close.js'
import { type ProcessQueuedByteBudget, wireSplice } from './splice-forwarder.js'

type VerifyRelayToken = (token: string) => Promise<RelayTokenClaims | null>
type HostState = 'proving' | 'active' | 'orphaned' | 'drain-only' | 'closed'

// A host's distance to its cell moves on the scale of a rehome, not a heartbeat,
// so a short window is enough to ride out one stalled ping.
const CONTROL_RTT_WINDOW = 8
const CONTROL_RTT_LOG_SAMPLE_THRESHOLD = 4
const CONTROL_RTT_LOG_INTERVAL_MS = 60 * 60 * 1000
// A pong claiming a multi-minute round trip is clock skew, not distance.
const CONTROL_RTT_MAX_PLAUSIBLE_MS = 120_000

// Wall clock can step backwards mid-accept; a negative latency would poison the
// percentiles it feeds.
function nonNegativeMs(elapsedMs: number): number {
  return Math.max(0, elapsedMs)
}

const CONTROL_ACTIVITY_RENEWAL_INTERVAL_MS = RELAY_PROTOCOL_LIMITS.controlPingIntervalMs * 2
// Preserve the existing 75s renewal runway after doubling the successful-call interval.
const CONTROL_ACTIVITY_LEASE_MS =
  ASSIGNMENT_LIMITS.activityLeaseMs +
  CONTROL_ACTIVITY_RENEWAL_INTERVAL_MS -
  RELAY_PROTOCOL_LIMITS.controlPingIntervalMs

// Past the 135-150 s liveness close, so a host that wakes briefly then sleeps never gets a move.
export const IDLE_REHOME_MIN_CONTROL_AGE_MS = 180_000

export type HostSession = {
  identity: RelayTokenClaims
  readonly relayHostId: string
  readonly generation: number
  assignmentEpoch: number
  // Null for a control admitted from memory until a flip back registers it.
  controlActivityId: string | null
  readonly controlResumeSecret: string
  // Refresh on rebind to attribute churn to the closing socket’s build.
  appVersion: string
  state: HostState
  socket: WebSocket | null
  // When the current control socket was wired; a rebind restarts it.
  controlWiredAt: number
  leaseExpiresAt: number
  orphanTimer: ReturnType<typeof setTimeout> | null
  heartbeatTimer: ReturnType<typeof setInterval> | null
  lastPongAt: number
  // The `t` of the ping still waiting for its echo; null once one has answered it.
  pendingPingAt: number | null
  controlRttSamplesMs: number[]
  controlRttLoggedAt: number | null
  authorityRevision: number
  activityRenewalDueAt: number
  activityRenewalAttempt: number
  activityRenewalCompletedAttempt: number
  activeConnIds: Set<string>
  activeSplices: Map<string, (code?: number, reason?: string) => void>
  pendingConns: Map<string, PendingConnection>
  // Capture before teardown drains maps or control-close logs report zero destroyed work.
  closingCounts: { splices: number; pending: number } | null
  regionalDrainAttemptId: string | null
  regionalDrainTimer: ReturnType<typeof setTimeout> | null
  regionalDrainExpiresAt: number | null
}

export type RegionalHostDrainOutcome = 'accepted' | 'already-accepted' | 'host-not-connected'

type PendingConnection = {
  connId: string
  connTicket: string
  reservation: CredentialReservation
  client: WebSocket
  attachTimer: ReturnType<typeof setTimeout>
  credentialActivityId: string | null
  // `memory`: a resume admitted from the seat, which writes no activity leases.
  phonePath: 'db' | 'memory'
  capacityReservation?: PendingHostDataReservation
  timing: ClientAcceptTiming
  earlyE2eeRequested?: boolean
  consumeLeadingClientFrame?: () => ((data: RawData, binary: boolean) => boolean) | undefined
}

function timingSafeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB)
}

// Carries the phone-side accept clock across to the desktop's data leg, which
// lands in a separate call and is the only place the accept is known to succeed.
type ClientAcceptTiming = {
  startedAt: number
  connOpenAt: number
  stageMs: Record<RelayClientAcceptStage, number>
}

function decodeCanonicalBase64(value: string, bytes: number): Uint8Array | null {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    return null
  }
  const decoded = Buffer.from(value, 'base64')
  return decoded.length === bytes && decoded.toString('base64') === value ? decoded : null
}

function relayHostId(publicKey: Uint8Array): string {
  return createHash('sha256').update(publicKey).digest('base64url').slice(0, 16)
}

function payload(raw: RawData, expectedType: string): unknown {
  if (typeof raw !== 'string' && !Buffer.isBuffer(raw)) return null
  try {
    const parsed = JSON.parse(raw.toString()) as Record<string, unknown>
    if (parsed.type !== expectedType) return null
    const { type: _type, ...rest } = parsed
    return rest
  } catch {
    return null
  }
}

// Who the token speaks for; only its expiry may change across a refresh or a resume.
function sameHostIdentity(current: RelayTokenClaims, next: RelayTokenClaims): boolean {
  return (
    next.sub === current.sub &&
    next.prof === current.prof &&
    next.org === current.org &&
    next.relayHostId === current.relayHostId
  )
}

function send(socket: WebSocket, type: string, message: object): void {
  socket.send(JSON.stringify({ type, ...message }))
}

// Whether `work` settled within `ms`; never rejects, and unref'd so it never holds exit.
async function settledWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const elapsed = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
    timer.unref?.()
  })
  const settled = await Promise.race([work.then(settledTrue, settledTrue), elapsed])
  clearTimeout(timer)
  return settled
}

function settledTrue(): true {
  return true
}

function readControlFrame(
  socket: WebSocket,
  timeoutMs: number,
  timeoutReason: string,
  receive: (raw: RawData, isBinary: boolean) => void,
  ended?: (how: 'timeout' | 'closed') => void
): void {
  if (socket.readyState !== socket.OPEN) {
    ended?.('closed')
    return
  }
  const timer = setTimeout(() => {
    finish()
    ended?.('timeout')
    socket.close(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, timeoutReason)
  }, timeoutMs)
  function finish(): void {
    clearTimeout(timer)
    socket.off('message', onMessage)
    socket.off('close', onClose)
  }
  function onClose(): void {
    finish()
    ended?.('closed')
  }
  function onMessage(raw: RawData, isBinary: boolean): void {
    finish()
    receive(raw, isBinary)
  }
  socket.once('message', onMessage)
  socket.once('close', onClose)
}

// Records one host control's pre-auth time, from the cell accepting the WebSocket to the
// hello's admission and proof being decided, exactly once.
type SettlePreAuth = (outcome: HostPreAuthOutcome, path: HostPreAuthPath) => void

const preAuthEnded =
  (settle: SettlePreAuth, path: HostPreAuthPath) =>
  (how: 'timeout' | 'closed'): void =>
    settle(how === 'timeout' ? 'refused' : 'abandoned', path)

// Hosts abandon connects after 15s; waiting much longer than that behind a
// stalled predecessor only accumulates doomed sockets.
const ACTIVATION_QUEUE_WAIT_MS = 30_000

// Release before telling host to redial or it meets row_busy; 3s covers Asia control+phone serial releases (~1s each, c34/c35), then close anyway.
export const DRAIN_RELEASE_BEFORE_CLOSE_MS = 3_000

// Finite 6h grant bounds missed drains/passive rebalance while cutting activation traffic ~6×. JWT and silence checks stay independent; symmetric jitter disperses cohorts without changing mean rebind rate.
export const CONTROL_LEASE_MS = 6 * 60 * 60 * 1000
export const CONTROL_LEASE_JITTER_MS = 30 * 60 * 1000

// Reserve admission on a cell: what the per-cell switch says, and the booking book it admits from.
export type CellReserveAdmission = {
  mode: () => CellAdmitMode
  ticketEnforce: () => boolean
  dryRunEnabled: () => boolean
  // A real booking: a placing director is there (the dead-man's evidence).
  directorContact?: () => void
  // The switch file's flip-back pace, when set.
  reregisterInFlight?: () => number | undefined
  // The switch file's phone path; it acts only while the cell is in reserve mode.
  phonePath?: () => 'db' | 'memory'
  // The pool-pressure shed's condition: a hello memory cannot admit is shed, not queued.
  databaseShedding: () => boolean
  book: CellReserveBook
  verifyLease: (input: {
    lease: string | undefined
    userId: string
    relayHostId: string
    helloEpoch: number
  }) => Promise<AssignmentLeaseClass>
}

// A leaver that closed for these reasons was moved off this cell; it may not rejoin from memory.
const NO_REJOIN_CLOSE_CODES: ReadonlySet<number> = new Set([
  RELAY_CLOSE_CODE.DRAINING,
  RELAY_CLOSE_CODE.WRONG_CELL
])
// A demoted duplicate keeps its splices this long, then closes so the desktop re-assigns.
export const DEMOTION_CLOSE_MS = 60_000
// Hosts whose highest generation is remembered; insertion order is age order. A host evicted
// here is long gone, so its successor restarting low meets no late leave.
const GENERATION_FLOOR_MAX_HOSTS = 100_000
// A flip back registers memory-admitted controls with at most this share of the pool in
// flight (US 10 -> 3, Asia 16 -> 5), so DB-path hellos and renewals keep the rest.
export const REREGISTER_POOL_SHARE = 1 / 3
const REREGISTER_TICK_MS = 100
// A row the ledger has not written yet gets this long; then the control is closed (4409).
export const REREGISTER_MAX_ATTEMPTS = 20
// An endless database retry stays visible: one line per this many consecutive stalls.
export const REREGISTER_STALL_LOG_EVERY = 20

// The switch-file override never takes the last two connections hellos and renewals need.
export function reregisterInFlightLimit(flag: number | undefined, databasePoolMax: number): number {
  if (flag === undefined) return Math.max(1, Math.floor(databasePoolMax * REREGISTER_POOL_SHARE))
  return Math.max(1, Math.min(flag, databasePoolMax - 2))
}

// `attempts` counts refusals from a database that answered; `stalls` paces retries of one that did not.
type ReregistrationEntry = { key: string; generation: number; attempts: number; stalls?: number; dueAt: number }

export class HostSessionRegistry {
  private readonly sessions = new Map<string, HostSession>()
  private readonly pendingConnOwners = new Map<string, HostSession>()
  private readonly activationQueues = new Map<string, Promise<void>>()
  // Outlive 30s orphan grace so phones can explain a signed-out host’s absence minutes later.
  private readonly hostCloseReasons = new HostCloseReasonMemory(() => this.now())
  private readonly hostCapabilities = new WeakMap<WebSocket, ReadonlySet<string>>()
  private draining = false
  private readonly drainTimers = new Set<ReturnType<typeof setTimeout>>()
  // Hosts whose drain has been sent. Paced sends land minutes apart, so "this cell is
  // draining" is not the same question as "this host has been told to leave".
  private readonly drainSentHosts = new Set<string>()
  private readonly seatLog: CellSeatLog
  private readonly postProofCloses: PostProofCloseLog
  private readonly phoneConnections: PhoneConnectionLog
  private readonly memoryConfirmations: MemoryResumeConfirmations
  // Seat key -> the demoted control socket. Its own set, not drainSentHosts: it ends with
  // that socket (close, rebind or a new join), so a later booking here is a fresh seat.
  private readonly demotedSeats = new Map<string, WebSocket>()
  private readonly seatDrift = new SeatDriftConfirmation()
  // The highest generation each host has had on this cell, kept after its session leaves the map.
  private readonly generationFloors = new Map<string, number>()
  private reregistration: {
    queue: ReregistrationEntry[]
    // Sessions already queued, given up on, or done in this pass: the rescan skips them.
    seen: Set<string>
    inFlight: number
    // relay_cells delta not yet written: one write per tick folds every activation's.
    cellDelta: number
    cellWriteInFlight: boolean
    timer: ReturnType<typeof setInterval>
  } | null = null

  private readonly idleWork = new Map<string, number>()
  private readonly idleAttempts = new Map<
    string,
    {
      attemptId: string
      authorityKey: string
      promise: Promise<IdleRegionalRehomeResult>
    }
  >()

  async idleRehome(
    input: {
      attemptId: string
      userId: string
      relayHostId: string
      sourceAssignmentEpoch: number
      sourceGeneration: number
      sourceCellIncarnation: string
      targetCellId: string
    },
    commit: () => Promise<IdleRegionalRehomeCommit>,
    reconcile: () => Promise<'committed' | 'not-committed' | 'stale'>
  ): Promise<IdleRegionalRehomeResult> {
    const authorityKey = JSON.stringify([
      input.userId,
      input.sourceAssignmentEpoch,
      input.sourceGeneration,
      input.sourceCellIncarnation,
      input.targetCellId
    ])
    const prior = this.idleAttempts.get(input.relayHostId)
    if (prior) {
      if (prior.attemptId !== input.attemptId) return { outcome: 'busy' }
      return prior.authorityKey === authorityKey ? prior.promise : { outcome: 'stale' }
    }
    const session = this.get(input)
    if (
      this.draining ||
      !session ||
      session.state !== 'active' ||
      session.generation !== input.sourceGeneration ||
      session.assignmentEpoch !== input.sourceAssignmentEpoch ||
      this.cellIncarnation !== input.sourceCellIncarnation
    ) {
      const durable = await reconcile()
      return { outcome: durable === 'committed' ? 'committed' : 'stale' }
    }
    if (
      !session.socket ||
      !this.hostCapabilities.get(session.socket)?.has(RELAY_HOST_CAPABILITY_IDLE_REGIONAL_REHOME)
    )
      return { outcome: 'deferred', reason: 'host-unsupported' }
    if (
      (this.idleWork.get(input.relayHostId) ?? 0) !== 0 ||
      session.activeConnIds.size !== 0 ||
      session.activeSplices.size !== 0 ||
      session.pendingConns.size !== 0 ||
      this.now() - session.controlWiredAt < IDLE_REHOME_MIN_CONTROL_AGE_MS
    )
      return { outcome: 'busy' }
    const revision = session.authorityRevision
    const promise = Promise.resolve().then(async () => {
      let outcome: IdleRegionalRehomeCommit['outcome']
      // The commit's reason survives only while the outcome stays deferred;
      // a reconcile that finds a durable outcome answers with that instead.
      let reason: IdleRegionalRehomeDeferReason | undefined
      try {
        const commitResult = await commit()
        outcome = commitResult.outcome
        reason = commitResult.reason
        if (outcome === 'deferred') {
          const durable = await reconcile()
          outcome = durable === 'not-committed' ? 'deferred' : durable
          if (outcome !== 'deferred') reason = undefined
        }
      } catch {
        let delay = 100
        for (;;) {
          try {
            const durable = await reconcile()
            outcome = durable === 'not-committed' ? 'deferred' : durable
            reason = undefined
            break
          } catch {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, delay)
              timer.unref?.()
            })
            delay = Math.min(delay * 2, 5000)
          }
        }
      }
      if (this.get(input) === session) {
        if (outcome !== 'deferred' || this.draining || session.authorityRevision !== revision) {
          this.closeDrainedSession(session)
        }
      }
      if (this.idleAttempts.get(input.relayHostId)?.promise === promise)
        this.idleAttempts.delete(input.relayHostId)
      return reason === undefined ? { outcome } : { outcome, reason }
    })
    this.idleAttempts.set(input.relayHostId, { attemptId: input.attemptId, authorityKey, promise })
    return promise
  }

  private beginIdleWork(hostId: string): (() => void) | null {
    if (this.idleAttempts.has(hostId)) return null
    this.idleWork.set(hostId, (this.idleWork.get(hostId) ?? 0) + 1)
    return () => {
      const remaining = (this.idleWork.get(hostId) ?? 1) - 1
      if (remaining === 0) this.idleWork.delete(hostId)
      else this.idleWork.set(hostId, remaining)
    }
  }

  constructor(
    private readonly config: RelayConfig,
    private readonly verifyRelayToken: VerifyRelayToken,
    private readonly store: RelayCredentialStore,
    private readonly assignments: RelayAssignmentStore,
    private readonly queuedByteBudget: ProcessQueuedByteBudget,
    private readonly observer: RelayRuntimeObserver,
    private readonly now: () => number = Date.now,
    private readonly random: () => number = Math.random,
    private readonly cellIncarnation?: string,
    private readonly assignmentLeaseShadow?: AssignmentLeaseShadow,
    private readonly reserveAdmission?: CellReserveAdmission
  ) {
    this.seatLog = new CellSeatLog(undefined, now)
    this.postProofCloses = new PostProofCloseLog(observer)
    this.phoneConnections = new PhoneConnectionLog(config.cellId)
    this.memoryConfirmations = new MemoryResumeConfirmations(store, now, (error) =>
      this.recordRenewalFailure(error)
    )
  }

  // Reserve mode is only ever a cell's, and only while its applied switch says so.
  private reserveMode(): boolean {
    return this.config.role === 'cell' && this.reserveAdmission?.mode() === 'reserve'
  }

  inReserveMode(): boolean {
    return this.reserveMode()
  }

  // The seat is authoritative only in reserve mode, so a dead-man trip or admitMode=db
  // turns the memory phone path off for new phones too.
  phonePathEffective(): 'db' | 'memory' {
    return this.reserveMode() && this.reserveAdmission?.phonePath?.() === 'memory' ? 'memory' : 'db'
  }

  // Flip-back leases every memory control without disconnecting it; rescan catches proofs landing after flip. Close 4409 when its row never names this cell.
  reregisterMemoryControls(): number {
    if (this.config.role !== 'cell') return 0
    if (this.reregistration) clearInterval(this.reregistration.timer)
    this.reregistration = null
    const state: NonNullable<HostSessionRegistry['reregistration']> = {
      queue: [],
      seen: new Set(),
      inFlight: 0,
      cellDelta: 0,
      cellWriteInFlight: false,
      timer: setInterval(() => this.reregisterTick(state), REREGISTER_TICK_MS)
    }
    state.timer.unref?.()
    const queued = this.rescanUnleasedControls(state)
    this.reregistration = state
    console.warn(
      JSON.stringify({
        event: 'orca_relay_cell_reregistration_started',
        ...this.logIdentity(),
        controls: queued
      })
    )
    return queued
  }

  reregistrationPending(): number {
    const state = this.reregistration
    return state ? state.queue.length + state.inFlight + (state.cellDelta === 0 ? 0 : 1) : 0
  }

  private rescanUnleasedControls(state: NonNullable<HostSessionRegistry['reregistration']>): number {
    const now = this.now()
    let queued = 0
    for (const [key, session] of this.sessions) {
      if (session.controlActivityId !== null || session.state === 'closed' || !session.socket) continue
      const seenKey = `${key}\u0000${session.generation}`
      if (state.seen.has(seenKey)) continue
      state.seen.add(seenKey)
      state.queue.push({ key, generation: session.generation, attempts: 0, dueAt: now })
      queued += 1
    }
    return queued
  }

  private reregisterTick(state: NonNullable<HostSessionRegistry['reregistration']>): void {
    // Back in reserve mode, the remaining controls need no lease again.
    if (this.reserveMode() || this.reregistration !== state) {
      clearInterval(state.timer)
      if (this.reregistration === state) this.reregistration = null
      return
    }
    this.flushReregistrationCellDelta(state)
    const now = this.now()
    const maxInFlight = reregisterInFlightLimit(
      this.reserveAdmission?.reregisterInFlight?.(),
      this.config.databasePoolMax
    )
    while (state.inFlight < maxInFlight) {
      const index = state.queue.findIndex((entry) => entry.dueAt <= now)
      if (index < 0) break
      const [entry] = state.queue.splice(index, 1)
      this.reregisterOne(state, entry!)
    }
    if (state.queue.length > 0 || state.inFlight > 0) return
    if (this.rescanUnleasedControls(state) > 0) return
    if (state.cellDelta !== 0 || state.cellWriteInFlight) return
    clearInterval(state.timer)
    this.reregistration = null
    console.warn(
      JSON.stringify({ event: 'orca_relay_cell_reregistration_finished', ...this.logIdentity() })
    )
  }

  private flushReregistrationCellDelta(state: NonNullable<HostSessionRegistry['reregistration']>): void {
    if (state.cellDelta === 0 || state.cellWriteInFlight) return
    const delta = state.cellDelta
    state.cellDelta = 0
    state.cellWriteInFlight = true
    void this.assignments
      .commitCellReservationDelta(this.config.cellId, delta)
      .catch(() => {
        // Retried next tick: the leases exist, only the cell's count is behind.
        state.cellDelta += delta
      })
      .finally(() => {
        state.cellWriteInFlight = false
      })
  }

  private reregisterOne(
    state: NonNullable<HostSessionRegistry['reregistration']>,
    entry: ReregistrationEntry
  ): void {
    const session = this.sessions.get(entry.key)
    if (
      !session ||
      session.state === 'closed' ||
      session.generation !== entry.generation ||
      session.controlActivityId !== null
    ) {
      return
    }
    const identity = { userId: session.identity.sub, relayHostId: session.relayHostId }
    const epoch = session.assignmentEpoch
    state.inFlight += 1
    void this.assignments
      .activateControlDeferringCell(identity, {
        cellId: this.config.cellId,
        assignmentEpoch: epoch,
        generation: session.generation,
        idleRegionalRehome:
          (session.socket &&
            this.hostCapabilities.get(session.socket)?.has(RELAY_HOST_CAPABILITY_IDLE_REGIONAL_REHOME)) ??
          false,
        cellIncarnation: this.cellIncarnation
      })
      .then(async ({ activityId, reservationDelta }) => {
        state.cellDelta += reservationDelta
        // As a database-path join does: an open migration onto this cell sees its host arrive.
        try {
          await this.assignments.markMigrationTargetRegistered(identity, {
            cellId: this.config.cellId,
            assignmentEpoch: epoch
          })
        } catch (error) {
          this.releaseActivityBestEffort(identity, activityId)
          throw error
        }
        return activityId
      })
      .then((activityId) => {
        const current = this.sessions.get(entry.key)
        if (
          current !== session ||
          session.state === 'closed' ||
          session.generation !== entry.generation ||
          session.assignmentEpoch !== epoch ||
          this.reserveMode()
        ) {
          // The control moved on while the lease was taken; it must not stay leased.
          this.releaseActivityBestEffort(identity, activityId)
          return
        }
        session.controlActivityId = activityId
        session.activityRenewalDueAt = this.now() + RELAY_PROTOCOL_LIMITS.controlPingIntervalMs
      })
      .catch((error: unknown) => {
        if (this.reregistration !== state) return
        const socket = session.socket
        const current =
          this.sessions.get(entry.key) === session &&
          session.generation === entry.generation &&
          socket?.readyState === socket?.OPEN
        // Retry unanswered DB/transient/23505 races while control stays open; count actual refusals toward give-up, allowing delayed ledger rows without dropping fleet-wide fallback.
        const unanswered =
          isRelayDatabaseTransientError(error) ||
          (error instanceof Error && error.message === 'database_lock_unavailable') ||
          (error as { code?: unknown } | null)?.code === '23505'
        if (unanswered) {
          if (!current) return
          entry.stalls = (entry.stalls ?? 0) + 1
          if (entry.stalls % REREGISTER_STALL_LOG_EVERY === 0) {
            console.warn(
              JSON.stringify({
                event: 'orca_relay_cell_reregistration_stalled',
                ...this.logIdentity(),
                relayHostIdDigest: relayHostLogDigest(session.relayHostId),
                stalls: entry.stalls,
                reason: error instanceof Error ? error.message : 'unknown'
              })
            )
          }
          entry.dueAt = this.now() + Math.min(5_000, 250 * 2 ** Math.min(entry.stalls, 5))
          state.queue.push(entry)
          return
        }
        entry.stalls = 0
        entry.attempts += 1
        if (entry.attempts < REREGISTER_MAX_ATTEMPTS) {
          entry.dueAt = this.now() + Math.min(5_000, 250 * 2 ** entry.attempts)
          state.queue.push(entry)
          return
        }
        console.warn(
          JSON.stringify({
            event: 'orca_relay_cell_reregistration_gave_up',
            ...this.logIdentity(),
            relayHostIdDigest: relayHostLogDigest(session.relayHostId),
            assignmentEpoch: epoch,
            reason: error instanceof Error ? error.message : 'unknown'
          })
        )
        // Its row names another seat: re-assign instead of serving unleased.
        if (current && socket) socket.close(RELAY_CLOSE_CODE.WRONG_CELL, 'control could not re-register')
      })
      .finally(() => {
        state.inFlight -= 1
      })
  }

  reserveCounts(): { bookings: number; intake: { perSec: number; burst: number; tokens: number } } | null {
    const book = this.reserveAdmission?.book
    return book ? { bookings: book.count(), intake: book.intakeSnapshot() } : null
  }

  reserve(request: ReserveRequest): ReserveOutcome[] {
    const admission = this.reserveAdmission
    if (this.config.role !== 'cell' || !admission || (request.dryRun && !admission.dryRunEnabled())) {
      return request.items.map(() => ({ outcome: 'off' }))
    }
    if (!request.dryRun) admission.directorContact?.()
    const context = {
      mode: admission.mode(),
      draining: this.draining,
      seatedEpoch: (userId: string, relayHostId: string) => {
        const seat = this.seatLog.seatOf(userId, relayHostId)
        return seat && !this.demotedSeats.has(this.key(userId, relayHostId)) ? seat.epoch : undefined
      }
    }
    return request.items.map((item) => {
      const outcome = admission.book.reserve(request.directorId, item, context, request.dryRun)
      if (outcome.outcome === 'ok' && !request.dryRun) {
        this.seatLog.append({
          kind: 'reserve',
          userId: item.userId,
          relayHostId: item.relayHostId,
          epoch: item.epoch,
          generation: 0,
          reservedBy: request.directorId,
          at: this.now()
        })
      }
      return outcome
    })
  }

  // The upgrade's view: a booked host claims its unit up to the hard cap, and neither a booked
  // nor a recently seated host needs the database, so the pool-pressure shed skips them.
  reserveAdmissionFor(identity: RelayIdentityKey): 'booked' | 'seated' | null {
    if (!this.reserveMode()) return null
    if (this.reserveAdmission!.book.has(identity.userId, identity.relayHostId)) return 'booked'
    const seat = this.seatLog.seatOf(identity.userId, identity.relayHostId)
    const left = this.seatLog.recentlyLeftOf(identity.userId, identity.relayHostId)
    return seat || (left && !NO_REJOIN_CLOSE_CODES.has(left.closeCode ?? 0)) ? 'seated' : null
  }

  // Seated here at this epoch, or left here at it within 10 minutes for a reason that
  // did not move the host away.
  private seatedHereAt(userId: string, relayHostId: string, epoch: number): boolean {
    if (this.drainSentHosts.has(relayHostId)) return false
    if (this.demotedSeats.has(this.key(userId, relayHostId))) return false
    const seat = this.seatLog.seatOf(userId, relayHostId)
    if (seat) return seat.epoch === epoch
    const left = this.seatLog.recentlyLeftOf(userId, relayHostId)
    return left !== undefined && left.epoch === epoch && !NO_REJOIN_CLOSE_CODES.has(left.closeCode ?? 0)
  }

  // A director names this seat the loser of a duplicate: stop taking phones for it now, and
  // close it once its splices have had time to finish. Repeats are one demotion.
  demote(request: DemoteRequest): 'demoted' | 'already-demoted' | 'draining' | 'not-seated' | 'off' {
    // Only a reserve-mode cell takes demotions, so flipping admitMode back reverts the route.
    if (!this.reserveMode()) return 'off'
    const session = this.get(request)
    const key = this.key(request.userId, request.relayHostId)
    // The seat the director saw: the same host rejoining here later is a different seat.
    const seat = this.seatLog.seatOf(request.userId, request.relayHostId)
    if (
      !session ||
      session.state === 'closed' ||
      !session.socket ||
      session.assignmentEpoch !== request.epoch ||
      seat?.joinedAt !== request.joinedAt
    ) {
      // Director named the exact logged seat; if no session backs it, repair the feed every director mirrors.
      const unbacked =
        seat?.epoch === request.epoch && seat.joinedAt === request.joinedAt
          ? unbackedSeatReason(seat, session)
          : null
      if (seat && unbacked) this.repairSeatDrift(seat, session, unbacked, 'demote')
      return 'not-seated'
    }
    // A drain already told this host to go: its own grace stands, never cut to the demotion's.
    if (this.drainSentHosts.has(session.relayHostId) || session.regionalDrainAttemptId) return 'draining'
    const socket = session.socket
    if (this.demotedSeats.get(key) === socket) return 'already-demoted'
    this.demotedSeats.set(key, socket)
    this.markSeatDrainOnly(session)
    const timer = setTimeout(() => {
      if (this.demotedSeats.get(key) === socket) {
        socket.close(RELAY_CLOSE_CODE.WRONG_CELL, 'seated on a newer cell')
      }
    }, DEMOTION_CLOSE_MS)
    timer.unref?.()
    console.warn(
      JSON.stringify({
        event: 'orca_relay_cell_seat_demoted',
        ...this.logIdentity(),
        relayHostIdDigest: relayHostLogDigest(session.relayHostId),
        assignmentEpoch: request.epoch
      })
    )
    return 'demoted'
  }

  // Batch heartbeat renewals per cell/window to replace per-host write transactions and avoid shared PostgreSQL buffer-header contention.
  private readonly controlRenewals = new ControlRenewalBatch(
    async (rows) => await this.assignments.renewControlActivities(rows),
    () => this.logIdentity(),
    (flush) => this.observer.recordControlRenewalFlush?.(flush)
  )

  // Uniform over [CONTROL_LEASE_MS - jitter, CONTROL_LEASE_MS + jitter).
  private controlLeaseExpiresAt(): number {
    const offset = Math.floor((this.random() * 2 - 1) * CONTROL_LEASE_JITTER_MS)
    return this.now() + CONTROL_LEASE_MS + offset
  }

  async acceptClient(
    socket: WebSocket,
    hostId: string,
    credential: string,
    capacityReservation?: PendingHostDataReservation,
    early?: {
      e2eeHello?: string
      consumeLeadingClientFrame?: () => ((data: RawData, binary: boolean) => boolean) | undefined
    }
  ): Promise<void> {
    const release = this.beginIdleWork(hostId)
    if (!release) {
      capacityReservation?.release()
      this.rejectClient(socket, RELAY_CLOSE_CODE.WRONG_CELL)
      return
    }
    try {
      await this.acceptClientUnfenced(socket, hostId, credential, capacityReservation, early)
    } finally {
      release()
    }
  }

  private async acceptClientUnfenced(
    socket: WebSocket,
    hostId: string,
    credential: string,
    capacityReservation?: PendingHostDataReservation,
    early?: {
      e2eeHello?: string
      consumeLeadingClientFrame?: () => ((data: RawData, binary: boolean) => boolean) | undefined
    }
  ): Promise<void> {
    // Paced drains tell hosts minutes apart; reject phones only after their host is told or the entire window becomes an outage.
    if (this.drainSentHosts.has(hostId)) {
      capacityReservation?.release()
      this.rejectClient(socket, RELAY_CLOSE_CODE.DRAINING)
      return
    }
    // Phones may hang up while serialized SQL waits; stop late accepts to avoid 10s leaked leases and host_data_reservation_already_bound.
    const acceptStartedAt = this.now()
    const abandonedByClient = (stage: RelayClientAcceptStage, cleanup?: () => void): boolean => {
      if (socket.readyState === socket.OPEN) return false
      capacityReservation?.release()
      cleanup?.()
      const elapsedMs = this.now() - acceptStartedAt
      this.observer.recordClientAcceptAbandoned?.(stage, elapsedMs)
      console.warn(
        JSON.stringify({ event: 'orca_relay_client_accept_abandoned', stage, elapsedMs })
      )
      return true
    }
    const stageMs: Record<RelayClientAcceptStage, number> = {
      assignment: 0,
      credential: 0,
      activity: 0
    }
    let stageCursor = acceptStartedAt
    const markStage = (stage: RelayClientAcceptStage): void => {
      const at = this.now()
      stageMs[stage] = at - stageCursor
      stageCursor = at
    }
    // Memory phone path: a resume is admitted from one device read and the seat, writing no leases.
    let memoryReservation: CredentialReservation | null = null
    let memoryMissedDevice = false
    if (this.config.role === 'cell' && this.phonePathEffective() === 'memory') {
      markStage('assignment')
      let found: Awaited<ReturnType<RelayCredentialStore['lookupResume']>>
      try {
        found = await this.store.lookupResume(hostId, credential)
      } catch (error) {
        // Never the invite path: an unread device is not a missing one.
        capacityReservation?.release()
        this.observer.recordPhoneAcceptDatabaseError?.()
        this.phoneConnections.databaseError(databaseCause(error))
        this.rejectClient(socket, RELAY_CLOSE_CODE.DRAINING)
        return
      }
      if (abandonedByClient('credential')) return
      // The switch turned off during the read: today's whole path, never a lease-less memory phone.
      if (this.phonePathEffective() === 'memory') {
        if (found.outcome === 'refused') {
          capacityReservation?.release()
          this.observer.recordAuth(false)
          this.rejectClient(socket, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL)
          return
        }
        if (found.outcome === 'resume') memoryReservation = found.reservation
        else memoryMissedDevice = true
      }
    }
    const reservation =
      memoryReservation ??
      (await this.reserveCredentialFromDatabase(
        socket,
        hostId,
        credential,
        memoryMissedDevice,
        capacityReservation,
        abandonedByClient,
        markStage
      ))
    if (!reservation) return
    this.observer.recordAuth(true)
    if (abandonedByClient('credential', () => this.failReservationBestEffort(reservation))) return
    markStage('credential')
    const sessionKey = this.key(reservation.userId, hostId)
    const session = this.sessions.get(sessionKey)
    if (session?.socket && this.demotedSeats.get(sessionKey) === session.socket) {
      capacityReservation?.release()
      await this.store.failReservation(reservation)
      this.rejectClient(socket, RELAY_CLOSE_CODE.DRAINING)
      return
    }
    if (
      !session ||
      session.state !== 'active' ||
      !session.socket ||
      session.socket.readyState !== session.socket.OPEN
    ) {
      capacityReservation?.release()
      if (memoryReservation) {
        await this.rejectMissedSeat(socket, reservation, sessionKey)
        return
      }
      await this.store.failReservation(reservation)
      // The only rejection that can name a cause: the host is genuinely absent.
      // The attach-deadline 4404 below fires while control is still connected.
      this.rejectClient(
        socket,
        RELAY_CLOSE_CODE.HOST_OFFLINE,
        this.hostCloseReasons.read(sessionKey)
      )
      return
    }
    if (session.activeConnIds.size + session.pendingConns.size >= 8) {
      capacityReservation?.release()
      await this.store.failReservation(reservation)
      this.rejectClient(socket, RELAY_CLOSE_CODE.LIMIT_EXCEEDED)
      return
    }
    const admittingSocket = session.socket
    const connId = randomUUID()
    const connTicket = randomBytes(32).toString('base64url')
    const identity = { userId: reservation.userId, relayHostId: hostId }
    const credentialActivityId =
      this.config.role === 'cell' && !memoryReservation
        ? `${reservation.credentialKind === 'invite' ? 'invite' : 'confirmation'}:${connId}`
        : null
    if (credentialActivityId) {
      try {
        await this.assignments.acquireActivity(identity, {
          activityId: credentialActivityId,
          kind: reservation.credentialKind === 'invite' ? 'invite' : 'confirmation',
          cellId: this.config.cellId
        })
      } catch {
        capacityReservation?.release()
        await this.store.failReservation(reservation)
        this.rejectClient(socket, RELAY_CLOSE_CODE.LIMIT_EXCEEDED)
        return
      }
    }
    if (
      abandonedByClient('activity', () => {
        this.failReservationBestEffort(reservation)
        if (credentialActivityId) this.releaseActivityBestEffort(identity, credentialActivityId)
      })
    ) {
      return
    }
    // Admission may have crossed a drain or control replacement while persisting activity.
    if (
      this.drainSentHosts.has(hostId) ||
      this.sessions.get(sessionKey) !== session ||
      session.state !== 'active' ||
      session.socket !== admittingSocket ||
      admittingSocket.readyState !== admittingSocket.OPEN
    ) {
      capacityReservation?.release()
      this.failReservationBestEffort(reservation)
      if (credentialActivityId) this.releaseActivityBestEffort(identity, credentialActivityId)
      this.rejectClient(socket, RELAY_CLOSE_CODE.WRONG_CELL)
      return
    }
    markStage('activity')
    const attachTimer = setTimeout(() => {
      this.deletePendingConn(session, connId)
      capacityReservation?.release()
      this.failReservationBestEffort(reservation)
      if (credentialActivityId) this.releaseActivityBestEffort(identity, credentialActivityId)
      this.recordAttachDeadline(session, reservation)
      // OTA phones redial this cell once, quickly: the control is still seated here.
      this.rejectClient(
        socket,
        RELAY_CLOSE_CODE.HOST_OFFLINE,
        RELAY_PHONE_CLOSE_REASON.HOST_ATTACH_TIMEOUT
      )
    }, RELAY_PROTOCOL_LIMITS.hostAttachDeadlineMs)
    const e2eeHelloSent =
      typeof early?.e2eeHello === 'string' &&
      early.e2eeHello.length > 0 &&
      early.e2eeHello.length <= MAX_EARLY_E2EE_HEADER_BYTES &&
      this.hostCapabilities.get(session.socket)?.has(RELAY_HOST_CAPABILITY_EARLY_E2EE_HELLO) === true
    const pending: PendingConnection = {
      connId,
      connTicket,
      reservation,
      client: socket,
      attachTimer,
      credentialActivityId,
      phonePath: memoryReservation ? 'memory' : 'db',
      capacityReservation,
      // Attach starts where the activity stage ended, so the conn-open send is
      // charged to it and no wall-clock gap goes unattributed.
      timing: { startedAt: acceptStartedAt, connOpenAt: stageCursor, stageMs },
      ...(e2eeHelloSent ? { earlyE2eeRequested: true } : {}),
      ...(early?.consumeLeadingClientFrame
        ? { consumeLeadingClientFrame: early.consumeLeadingClientFrame }
        : {})
    }
    capacityReservation?.bind(connId)
    session.pendingConns.set(connId, pending)
    this.pendingConnOwners.set(connId, session)
    send(session.socket, 'conn-open', {
      connId,
      connTicket,
      kind: reservation.credentialKind,
      relayDeviceId: reservation.relayDeviceId,
      attachDeadlineMs: RELAY_PROTOCOL_LIMITS.hostAttachDeadlineMs,
      ...(e2eeHelloSent ? { e2eeHello: early!.e2eeHello } : {})
    })
    socket.once('close', () => {
      const current = session.pendingConns.get(connId)
      if (current?.client === socket) {
        clearTimeout(current.attachTimer)
        this.deletePendingConn(session, connId)
        current.capacityReservation?.release()
        this.failReservationBestEffort(current.reservation)
        if (current.credentialActivityId) {
          this.releaseActivityBestEffort(identity, current.credentialActivityId)
        }
      }
    })
  }

  // Today's credential path: invites, and every resume while the phone path is db. `deviceMissed`:
  // the memory path already found no device row, so only the invite lookup is left.
  private async reserveCredentialFromDatabase(
    socket: WebSocket,
    hostId: string,
    credential: string,
    deviceMissed: boolean,
    capacityReservation: PendingHostDataReservation | undefined,
    abandonedByClient: (stage: RelayClientAcceptStage, cleanup?: () => void) => boolean,
    markStage: (stage: RelayClientAcceptStage) => void
  ): Promise<CredentialReservation | null> {
    if (this.config.role === 'cell') {
      // Check abandonment between pooled round trips so departed phones cannot drive the rest of the lookup chain.
      let outerIdentity = deviceMissed ? null : await this.store.resolveResume(hostId, credential)
      if (abandonedByClient('assignment')) return null
      if (!outerIdentity) {
        outerIdentity = await this.store.resolveInviteForMove(hostId, credential)
        if (abandonedByClient('assignment')) return null
      }
      const assignment = outerIdentity
        ? await this.assignments.resolve({ userId: outerIdentity.userId, relayHostId: hostId })
        : null
      if (!assignment || assignment.cellId !== this.config.cellId) {
        capacityReservation?.release()
        this.observer.recordAuth(false)
        this.rejectClient(socket, RELAY_CLOSE_CODE.WRONG_CELL)
        return null
      }
      if (abandonedByClient('assignment')) return null
    }
    markStage('assignment')
    const reservation = await this.store.reserveCredential(hostId, credential)
    if (reservation === null || reservation === INVITE_BUSY) {
      capacityReservation?.release()
      this.observer.recordAuth(false)
      this.rejectClient(
        socket,
        reservation === INVITE_BUSY ? RELAY_CLOSE_CODE.LIMIT_EXCEEDED : RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL
      )
      return null
    }
    return reservation
  }

  // One assignment read distinguishes moved/offline for missing seats; rows naming this cell may be lost ledger writes (up to 10min), so log them.
  private async rejectMissedSeat(
    socket: WebSocket,
    reservation: CredentialReservation,
    sessionKey: string
  ): Promise<void> {
    let elsewhere: boolean
    try {
      const row = await this.assignments.resolve({
        userId: reservation.userId,
        relayHostId: reservation.relayHostId
      })
      elsewhere = row !== null && row.cellId !== this.config.cellId
      if (row?.cellId === this.config.cellId) this.phoneConnections.missRowNamesHere(reservation.relayHostId)
    } catch (error) {
      this.phoneConnections.missReadError(databaseCause(error))
      elsewhere = true
    }
    if (elsewhere) {
      this.rejectClient(socket, RELAY_CLOSE_CODE.WRONG_CELL)
      return
    }
    this.rejectClient(socket, RELAY_CLOSE_CODE.HOST_OFFLINE, this.hostCloseReasons.read(sessionKey))
  }

  private forgetPendingConnOwner(session: HostSession, connId: string): void {
    if (this.pendingConnOwners.get(connId) === session) {
      this.pendingConnOwners.delete(connId)
    }
  }

  private deletePendingConn(session: HostSession, connId: string): void {
    session.pendingConns.delete(connId)
    this.forgetPendingConnOwner(session, connId)
  }

  canAttachHostDataEarly(
    connId: string,
    connTicket: string,
    generation: number,
    earlyE2eeReady: string | null
  ): { ok: boolean; forwardE2eeReady: boolean } {
    const owner = this.pendingConnOwners.get(connId)
    const pending = owner?.pendingConns.get(connId)
    if (
      !owner ||
      !pending ||
      !timingSafeEqualUtf8(pending.connTicket, connTicket) ||
      owner.generation !== generation ||
      (owner.state !== 'active' && owner.state !== 'drain-only') ||
      pending.client.readyState !== pending.client.OPEN
    ) {
      return { ok: false, forwardE2eeReady: false }
    }
    return { ok: true, forwardE2eeReady: Boolean(earlyE2eeReady && pending.earlyE2eeRequested) }
  }

  async acceptHostData(
    socket: WebSocket,
    connId: string,
    connTicket: string,
    generation: number,
    earlyE2eeReady?: string | null,
    attachedByUpgrade = false
  ): Promise<boolean> {
    const owner = this.pendingConnOwners.get(connId)
    const release = owner ? this.beginIdleWork(owner.relayHostId) : () => {}
    if (!release) {
      socket.close(RELAY_CLOSE_CODE.WRONG_CELL, 'idle cutover in progress')
      return false
    }
    try {
      return await this.acceptHostDataUnfenced(
        socket,
        connId,
        connTicket,
        generation,
        owner,
        earlyE2eeReady,
        attachedByUpgrade
      )
    } finally {
      release()
    }
  }

  private async acceptHostDataUnfenced(
    socket: WebSocket,
    connId: string,
    connTicket: string,
    generation: number,
    session: HostSession | undefined,
    earlyE2eeReady?: string | null,
    attachedByUpgrade = false
  ): Promise<boolean> {
    const pending = session?.pendingConns.get(connId)
    if (
      !session ||
      !pending ||
      !timingSafeEqualUtf8(pending.connTicket, connTicket) ||
      session.generation !== generation ||
      (session.state !== 'active' && session.state !== 'drain-only')
    ) {
      this.observer.recordAuth(false)
      socket.close(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host data ticket')
      return false
    }
    this.observer.recordAuth(true)
    const attachedAt = this.now()
    clearTimeout(pending.attachTimer)
    this.deletePendingConn(session, connId)
    session.activeConnIds.add(connId)
    const basisDeadline =
      pending.reservation.credentialKind === 'resume'
        ? this.now() + RELAY_PROTOCOL_LIMITS.resumeConfirmationDeadlineMs
        : pending.reservation.leaseExpiresAt
    const identity = {
      userId: pending.reservation.userId,
      relayHostId: pending.reservation.relayHostId
    }
    const spliceActivityId =
      this.config.role === 'cell' && pending.phonePath === 'db' ? `splice:${connId}` : null
    try {
      if (spliceActivityId) {
        await this.assignments.acquireActivity(identity, {
          activityId: spliceActivityId,
          kind: 'splice',
          cellId: this.config.cellId
        })
      }
      if (pending.phonePath === 'memory') {
        this.openMemoryBasis(pending, connId, session.generation, basisDeadline)
      } else {
        await this.store.recordConnectionBasis({
          ...pending.reservation,
          basisConnId: connId,
          owningControlGeneration: session.generation,
          deadline: basisDeadline
        })
      }
    } catch {
      session.activeConnIds.delete(connId)
      await this.store.failReservation(pending.reservation)
      if (spliceActivityId) this.releaseActivityBestEffort(identity, spliceActivityId)
      if (pending.credentialActivityId) {
        this.releaseActivityBestEffort(identity, pending.credentialActivityId)
      }
      this.rejectClient(pending.client, RELAY_CLOSE_CODE.LIMIT_EXCEEDED)
      socket.close(RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'basis persistence failed')
      return false
    }
    // Already admitted attachments may finish a regional drain, but never a retired generation.
    if (
      this.drainSentHosts.has(identity.relayHostId) ||
      this.sessions.get(this.key(identity.userId, identity.relayHostId)) !== session ||
      this.get(identity)?.state === 'closed' ||
      !session.activeConnIds.has(connId) ||
      socket.readyState !== socket.OPEN ||
      pending.client.readyState !== pending.client.OPEN
    ) {
      session.activeConnIds.delete(connId)
      pending.capacityReservation?.release()
      this.closeBasis(pending, connId)
      this.failReservationBestEffort(pending.reservation)
      if (spliceActivityId) this.releaseActivityBestEffort(identity, spliceActivityId)
      if (pending.credentialActivityId) {
        this.releaseActivityBestEffort(identity, pending.credentialActivityId)
      }
      this.rejectClient(pending.client, RELAY_CLOSE_CODE.DRAINING)
      socket.close(RELAY_CLOSE_CODE.DRAINING, 'host retired during attachment')
      return false
    }
    const dropLeadingClientFrame = pending.consumeLeadingClientFrame?.()
    const dropLeadingHostFrame = attachedByUpgrade
      ? (data: RawData, binary: boolean) =>
          !binary && data.toString().startsWith('{"type":"host-data-auth"')
      : undefined
    const close = wireSplice({
      client: pending.client,
      host: socket,
      budget: this.queuedByteBudget,
      ...(dropLeadingClientFrame ? { dropLeadingClientFrame } : {}),
      ...(dropLeadingHostFrame ? { dropLeadingHostFrame } : {}),
      onClose: () => {
        session.activeConnIds.delete(connId)
        session.activeSplices.delete(connId)
        this.closeBasis(pending, connId)
        if (spliceActivityId) this.releaseActivityBestEffort(identity, spliceActivityId)
        if (pending.credentialActivityId) {
          this.releaseActivityBestEffort(identity, pending.credentialActivityId)
        }
      },
      onForwardedBytes: (bytes) => this.observer.recordForwardedBytes(bytes),
      onClosed: (closeInfo) => {
        this.observer.recordSpliceClose?.(closeInfo.trigger)
        // Only abnormal closes are logged; routine peer disconnects would be
        // one line per phone backgrounding.
        if (
          closeInfo.code === RELAY_CLOSE_CODE.LIMIT_EXCEEDED ||
          closeInfo.trigger.includes('error') ||
          closeInfo.trigger.includes('oversize')
        ) {
          console.warn(
            `[orca-relay] splice closed host=${relayHostLogDigest(session.relayHostId)}` +
              ` trigger=${closeInfo.trigger} code=${closeInfo.code}` +
              ` reason=${JSON.stringify(closeInfo.reason)}`
          )
        }
      }
    })
    session.activeSplices.set(connId, close)
    if (pending.client.readyState !== pending.client.OPEN || socket.readyState !== socket.OPEN) {
      close()
      return false
    }
    const helloAt = this.now()
    const forwardE2eeReady = Boolean(earlyE2eeReady && pending.earlyE2eeRequested)
    send(pending.client, 'relay-hello', {
      ok: true,
      credentialKind: pending.reservation.credentialKind,
      leaseExpiresAt: pending.reservation.leaseExpiresAt,
      ...(pending.reservation.credentialKind === 'resume'
        ? {
            acceptedCredentialVersion: pending.reservation.acceptedCredentialVersion,
            acceptedAs: pending.reservation.acceptedAs,
            resumeExpiresAt: pending.reservation.resumeExpiresAt,
            ...(pending.reservation.graceExpiresAt === undefined
              ? {}
              : { graceExpiresAt: pending.reservation.graceExpiresAt })
          }
        : {}),
      ...(forwardE2eeReady ? { e2eeHelloForwarded: true } : {})
    })
    if (forwardE2eeReady && pending.client.readyState === pending.client.OPEN) {
      pending.client.send(earlyE2eeReady!)
    }
    this.recordClientAcceptCompleted(session, pending, attachedAt, helloAt)
    return true
  }

  // The stages tile the whole accept, so their sum is the total minus only the
  // clamping above: `basis` is the splice lease and connection-basis writes that
  // land between the host data leg and relay-hello.
  private recordClientAcceptCompleted(
    session: HostSession,
    pending: PendingConnection,
    attachedAt: number,
    helloAt: number
  ): void {
    const stageMs: Record<RelayClientAcceptTimedStage, number> = {
      assignment: nonNegativeMs(pending.timing.stageMs.assignment),
      credential: nonNegativeMs(pending.timing.stageMs.credential),
      activity: nonNegativeMs(pending.timing.stageMs.activity),
      attach: nonNegativeMs(attachedAt - pending.timing.connOpenAt),
      basis: nonNegativeMs(helloAt - attachedAt)
    }
    const totalMs = nonNegativeMs(helloAt - pending.timing.startedAt)
    this.observer.recordClientAcceptCompleted?.({ totalMs, stageMs, phonePath: pending.phonePath })
    console.log(
      JSON.stringify({
        event: 'orca_relay_client_accept_completed',
        ...this.logIdentity(),
        ...this.sessionPlacementLogFields(session),
        credentialKind: pending.reservation.credentialKind,
        phonePath: pending.phonePath,
        stageMs,
        totalMs,
        relayHostIdDigest: relayHostLogDigest(session.relayHostId)
      })
    )
  }

  private sessionPlacementLogFields(session: HostSession) {
    return {
      assignmentEpoch: session.assignmentEpoch,
      controlGeneration: session.generation,
      drainMode: session.regionalDrainAttemptId ? 'deadline' : 'none'
    }
  }

  // Matches the runtime metrics event so a log line and a metric point can be
  // joined back to the process that emitted them.
  private logIdentity(): { role: string; cellId: string; region: RelayRegion } {
    return {
      role: this.config.role,
      cellId: this.config.cellId,
      region: this.config.region ?? RELAY_DEFAULT_REGION
    }
  }

  // Time only outstanding ping echoes, once per ping; superseded pongs still prove liveness but cannot flood samples/logs.
  private recordControlRtt(session: HostSession, echoedPingAt: unknown): void {
    if (typeof echoedPingAt !== 'number' || echoedPingAt !== session.pendingPingAt) return
    session.pendingPingAt = null
    const now = this.now()
    const rttMs = now - echoedPingAt
    if (rttMs < 0 || rttMs > CONTROL_RTT_MAX_PLAUSIBLE_MS) return
    this.observer.recordControlRtt?.(rttMs)
    const samples = session.controlRttSamplesMs
    samples.push(rttMs)
    if (samples.length > CONTROL_RTT_WINDOW) samples.shift()
    if (samples.length < CONTROL_RTT_LOG_SAMPLE_THRESHOLD) return
    if (
      session.controlRttLoggedAt !== null &&
      now - session.controlRttLoggedAt < CONTROL_RTT_LOG_INTERVAL_MS
    ) {
      return
    }
    session.controlRttLoggedAt = now
    console.log(
      JSON.stringify({
        event: 'orca_relay_host_control_rtt',
        ...this.logIdentity(),
        ...this.sessionPlacementLogFields(session),
        relayHostIdDigest: relayHostLogDigest(session.relayHostId),
        rttMsMedian: percentile(samples, 0.5),
        sampleCount: samples.length
      })
    )
  }

  acceptControl(
    socket: WebSocket,
    identity: RelayTokenClaims,
    connectionInclusionWatermark?: number,
    hostCapabilities?: ReadonlySet<string>,
    assignmentLease?: string
  ): void {
    const settlePreAuth = this.startPreAuth(socket)
    const refuse = (code: number, reason: string): void => {
      settlePreAuth('refused', 'beforeCheck')
      socket.close(code, reason)
    }
    if (this.idleAttempts.has(identity.relayHostId)) {
      refuse(RELAY_CLOSE_CODE.WRONG_CELL, 'idle cutover in progress')
      return
    }
    // Keyed by socket, not session: a rebind swaps the session's socket, and the
    // successor's own advertisement is the only one that describes its decoder.
    if (hostCapabilities?.size) this.hostCapabilities.set(socket, hostCapabilities)
    if (this.draining) {
      refuse(RELAY_CLOSE_CODE.DRAINING, 'relay draining')
      return
    }
    readControlFrame(
      socket,
      2_000,
      'host hello timeout',
      (raw, isBinary) => {
        if (isBinary) {
          refuse(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'host hello must be text')
          return
        }
        this.guardSessionTask(
          () =>
            this.beginProof(
              socket,
              identity,
              payload(raw, 'host-hello'),
              settlePreAuth,
              connectionInclusionWatermark,
              assignmentLease
            ).catch((error: unknown) => {
              // guardSessionTask closes the socket, so any throw refuses the hello as beforeCheck,
              // including one after the database answered (e.g. in send or the session lookup).
              settlePreAuth('refused', 'beforeCheck')
              throw error
            }),
          socket,
          'host hello proof'
        )
      },
      preAuthEnded(settlePreAuth, 'beforeCheck')
    )
  }

  private startPreAuth(socket: WebSocket): SettlePreAuth {
    const startedAt = this.now()
    let settled = false
    return (outcome, path) => {
      if (settled) return
      settled = true
      // A decision made after the host hung up never reached it, so it counts as abandoned.
      const recorded = socket.readyState === socket.OPEN ? outcome : 'abandoned'
      this.observer.recordHostPreAuth?.(path, recorded, nonNegativeMs(this.now() - startedAt))
    }
  }

  // Dependency failure must cost one handshake/command, not crash the cell and erase draining state. Contract close 4429 retries this endpoint.
  private guardSessionTask(
    task: () => Promise<void>,
    socket: WebSocket | null,
    context: string
  ): void {
    void (async () => task())()
      .catch((error: unknown) => {
        const message = (error instanceof Error ? error.message : 'unknown')
          // Untruncated, unlike peer-supplied close reasons: this is the
          // primary diagnostic for the next rejection class.
          .replace(/[^\x20-\x7e]/g, '')
        console.warn(`[orca-relay] ${context} failed: ${message}`)
        socket?.close(RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'relay temporarily unavailable')
      })
      // Terminal: a throw in the handler above must not itself crash the process.
      .catch(() => {})
  }

  get(identity: RelayIdentityKey): HostSession | null {
    return this.sessions.get(this.key(identity.userId, identity.relayHostId)) ?? null
  }

  hasActiveControl(identity: RelayIdentityKey): boolean {
    const session = this.get(identity)
    return (
      session !== null &&
      session.state === 'active' &&
      session.socket !== null &&
      session.socket.readyState === session.socket.OPEN
    )
  }

  runtimeCounts(): { controls: number; splices: number; pendingSplices: number } {
    let controls = 0
    let splices = 0
    let pendingSplices = 0
    for (const session of this.sessions.values()) {
      const socket = session.socket
      if (
        socket !== null &&
        socket.readyState === socket.OPEN &&
        (session.state === 'active' || session.state === 'drain-only')
      ) {
        controls++
      }
      splices += session.activeSplices.size
      pendingSplices += session.pendingConns.size
    }
    return { controls, splices, pendingSplices }
  }

  drain(graceMs: number, options: { paceWindowMs?: number } = {}): void {
    this.draining = true
    // A draining cell admits no booking, so the units they hold go back now.
    this.reserveAdmission?.book.clear()
    // Later drain supersedes all earlier paced timers; stale sends would repeat closes and hold exit through a shortened window.
    for (const timer of this.drainTimers) clearTimeout(timer)
    this.drainTimers.clear()
    const paceWindowMs = Math.max(0, Math.trunc(options.paceWindowMs ?? 0))
    const targets = [...this.sessions.values()].filter((session) => session.state !== 'closed')
    // Desktop redials on drain receipt regardless of grace; pace sends to spread reconnect load.
    const step = paceWindowMs > 0 && targets.length > 1 ? paceWindowMs / (targets.length - 1) : 0
    for (const [index, session] of targets.entries()) {
      const delay = Math.round(step * index)
      if (delay === 0) {
        this.sendDrain(session, graceMs)
        continue
      }
      this.scheduleDrainTimer(delay, () => this.sendDrain(session, graceMs))
    }
  }

  // A session is only fenced when it is told, not when the drain starts: until its send
  // lands it is an ordinary live host, and its phones have to keep being able to reach it.
  private sendDrain(session: HostSession, graceMs: number): void {
    if (session.state === 'closed') return
    session.authorityRevision += 1
    this.markSeatDrainOnly(session)
    this.drainSentHosts.add(session.relayHostId)
    // With no grace the host is told by the close, after its release, not ahead of it.
    if (graceMs > 0 && session.socket) {
      send(session.socket, 'drain', { graceMs, recovery: 'resolve-director' })
    }
    this.scheduleDrainTimer(graceMs, () => this.closeDrainedSession(session, graceMs === 0))
  }

  // Unref'd so a drain in flight never holds the process open past its own work.
  private scheduleDrainTimer(delayMs: number, run: () => void): void {
    const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
      this.drainTimers.delete(timer)
      run()
    }, delayMs)
    timer.unref?.()
    this.drainTimers.add(timer)
  }

  drainHost(input: {
    attemptId: string
    userId: string
    relayHostId: string
    sourceAssignmentEpoch: number
    graceMs: number
    sourceCellIncarnation?: string
  }): RegionalHostDrainOutcome | Promise<RegionalHostDrainOutcome> {
    const session = this.get(input)
    if (!session || session.state === 'closed') return 'host-not-connected'
    if (session.assignmentEpoch !== input.sourceAssignmentEpoch) {
      throw new Error('regional_rehome_assignment_epoch_mismatch')
    }
    if (session.regionalDrainAttemptId) {
      if (session.regionalDrainAttemptId !== input.attemptId) {
        throw new Error('regional_rehome_attempt_conflict')
      }
      this.reassertRegionalDrain(session)
      return 'already-accepted'
    }
    session.authorityRevision += 1
    session.regionalDrainAttemptId = input.attemptId
    session.regionalDrainExpiresAt = this.now() + input.graceMs
    this.reassertRegionalDrain(session)
    session.regionalDrainTimer = setTimeout(() => this.closeDrainedSession(session), input.graceMs)
    return 'accepted'
  }

  isDraining(): boolean {
    return this.draining
  }

  private async beginProof(
    socket: WebSocket,
    identity: RelayTokenClaims,
    candidate: unknown,
    settlePreAuth: SettlePreAuth,
    connectionInclusionWatermark?: number,
    assignmentLease?: string
  ): Promise<void> {
    // Which check decided the hello; refusals before one answers stay 'beforeCheck'.
    let path: HostPreAuthPath = 'beforeCheck'
    const refuse = (code: number, reason: string): void => {
      settlePreAuth('refused', path)
      this.observer.recordAuth(false)
      socket.close(code, reason)
    }
    const hello = HostHelloSchema.safeParse(candidate)
    const hostPublicKey = hello.success
      ? decodeCanonicalBase64(hello.data.hostPublicKeyB64, 32)
      : null
    if (!hello.success) {
      refuse(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host hello')
      return
    }
    if (!hostPublicKey) {
      refuse(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host public key')
      return
    }
    if (
      hello.data.relayHostId !== identity.relayHostId ||
      relayHostId(hostPublicKey) !== identity.relayHostId
    ) {
      refuse(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'host key binding mismatch')
      return
    }
    const leaseShadow = this.config.role === 'cell' ? this.assignmentLeaseShadow : undefined
    const leaseCheck =
      leaseShadow?.check({
        lease: assignmentLease,
        userId: identity.sub,
        relayHostId: identity.relayHostId,
        helloEpoch: hello.data.assignmentEpoch
      }) ?? null
    // Reserve mode admits, in order, a booking, a seat this cell remembers, and (dark) a valid
    // lease; anything else falls to today's database check. The mode is read once per hello.
    const reserveMode = this.reserveMode()
    let reservedBy: string | undefined
    let admittedFromMemory = false
    if (reserveMode) {
      const booking = this.reserveAdmission!.book.take(
        identity.sub,
        identity.relayHostId,
        hello.data.assignmentEpoch
      )
      reservedBy = booking?.directorId
      admittedFromMemory =
        booking !== null ||
        this.seatedHereAt(identity.sub, identity.relayHostId, hello.data.assignmentEpoch) ||
        (this.reserveAdmission!.ticketEnforce() &&
          (await this.reserveAdmission!.verifyLease({
            lease: assignmentLease,
            userId: identity.sub,
            relayHostId: identity.relayHostId,
            helloEpoch: hello.data.assignmentEpoch
          })) === 'valid')
      if (admittedFromMemory) path = 'reserve'
    }
    if (reserveMode && !admittedFromMemory && this.reserveAdmission!.databaseShedding()) {
      // Memory cannot admit it (e.g. seated here, but at another epoch), and the wedged pool
      // would only time out its database check: shed it now, as the upgrade shed does.
      refuse(RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'relay temporarily unavailable')
      return
    }
    const assignmentReadStartedAt = performance.now()
    const assignmentValid =
      admittedFromMemory ||
      (await this.assignments.verifyCellAssignment({
        userId: identity.sub,
        relayHostId: identity.relayHostId,
        cellId: this.config.cellId,
        assignmentEpoch: hello.data.assignmentEpoch,
        allowUnassignedBootstrap: this.config.role === 'combined'
      }))
    // The database answer decides; the lease is only compared with it.
    if (leaseShadow && leaseCheck && !admittedFromMemory) {
      leaseShadow.record(
        leaseCheck,
        assignmentValid,
        performance.now() - assignmentReadStartedAt
      )
    }
    if (!admittedFromMemory) path = 'db'
    if (!assignmentValid) {
      refuse(RELAY_CLOSE_CODE.WRONG_CELL, 'wrong assignment epoch')
      return
    }
    if (socket.readyState !== socket.OPEN) {
      settlePreAuth('abandoned', path)
      return
    }

    const key = this.key(identity.sub, identity.relayHostId)
    const existing = this.sessions.get(key)
    const rebind = Boolean(
      existing &&
      hello.data.controlResumeSecret &&
      hello.data.controlResumeSecret === existing.controlResumeSecret &&
      (existing.state === 'orphaned' || existing.state === 'active') &&
      sameHostIdentity(existing.identity, identity)
    )
    // Advance beyond remembered generations after map removal; delayed old socket leaves must never erase successor seats.
    const floor = this.generationFloors.get(key) ?? 0
    const generation = rebind ? existing!.generation : Math.max(existing?.generation ?? 0, floor) + 1
    const ephemeral = nacl.box.keyPair()
    const challengeNonce = randomBytes(nacl.box.nonceLength)
    const challengeSecret = randomBytes(32)
    const challengeId = randomUUID()
    const issuedAt = this.now()
    const expiresAt = issuedAt + 10_000
    const transcript = buildHostProofTranscript({
      relayOrigin: this.config.publicUrl,
      relayEphemeralPublicKey: ephemeral.publicKey,
      challengeNonce,
      challengeId,
      issuedAt,
      expiresAt,
      userId: identity.sub,
      profileId: identity.prof,
      organizationId: identity.org ?? '',
      relayHostId: identity.relayHostId,
      hostPublicKey,
      assignmentEpoch: hello.data.assignmentEpoch,
      previousGeneration: hello.data.previousGeneration,
      resumeRequested: rebind
    })
    const plaintext = buildHostChallengePlaintext(transcript, challengeSecret)
    const ciphertext = nacl.box(plaintext, challengeNonce, hostPublicKey, ephemeral.secretKey)
    const expectedProof = createHmac('sha256', challengeSecret)
      .update(buildHostProofMacInput(transcript))
      .digest()
    send(socket, 'host-challenge', {
      challengeId,
      relayEphemeralPublicKeyB64: Buffer.from(ephemeral.publicKey).toString('base64'),
      nonceB64: Buffer.from(challengeNonce).toString('base64'),
      ciphertextB64: Buffer.from(ciphertext).toString('base64'),
      expiresAt
    })
    readControlFrame(
      socket,
      10_000,
      'host proof timeout',
      (raw, isBinary) => {
        const ack = isBinary
          ? null
          : HostChallengeAckSchema.safeParse(payload(raw, 'host-challenge-ack'))
        const proof = ack?.success ? decodeCanonicalBase64(ack.data.proofB64, 32) : null
        if (
          !ack?.success ||
          ack.data.challengeId !== challengeId ||
          !proof ||
          this.now() > expiresAt ||
          !timingSafeEqual(proof, expectedProof)
        ) {
          refuse(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host proof')
          return
        }
        settlePreAuth('admitted', path)
        this.observer.recordAuth(true)
        this.guardSessionTask(
          () =>
            this.activate(
              socket,
              identity,
              existing ?? null,
              generation,
              rebind,
              hello.data.assignmentEpoch,
              hello.data.appVersion,
              connectionInclusionWatermark,
              admittedFromMemory ? { reservedBy } : undefined
            ),
          socket,
          'host activation'
        )
      },
      preAuthEnded(settlePreAuth, path)
    )
  }

  private activate(
    socket: WebSocket,
    identity: RelayTokenClaims,
    existing: HostSession | null,
    generation: number,
    rebind: boolean,
    assignmentEpoch: number,
    appVersion: string,
    connectionInclusionWatermark?: number,
    // Present when the hello was admitted from memory: no database registration.
    reserved?: { reservedBy?: string }
  ): Promise<void> {
    const refused = { relayHostId: identity.relayHostId, generation, appVersion }
    const release = this.beginIdleWork(identity.relayHostId)
    if (!release) {
      this.refuseProvenControl(
        socket,
        refused,
        RELAY_CLOSE_CODE.WRONG_CELL,
        'idle cutover in progress'
      )
      return Promise.resolve()
    }
    const key = this.key(identity.sub, identity.relayHostId)
    const previous = this.activationQueues.get(key) ?? Promise.resolve()
    // The timeout only fails this waiting socket; the queue entry still chains
    // behind the stalled predecessor so activations never run concurrently.
    let queueWaitExpired = false
    const queueWaitTimer = setTimeout(() => {
      queueWaitExpired = true
      this.refuseProvenControl(
        socket,
        refused,
        RELAY_CLOSE_CODE.LIMIT_EXCEEDED,
        'control activation queue stalled',
        undefined,
        'host closed while queued'
      )
    }, ACTIVATION_QUEUE_WAIT_MS)
    queueWaitTimer.unref?.()
    const activation = previous
      .catch(() => undefined)
      .then(async () => {
        clearTimeout(queueWaitTimer)
        if (queueWaitExpired) return
        if (socket.readyState !== socket.OPEN) {
          this.postProofCloses.record({
            ...refused,
            code: null,
            reason: 'host closed while queued'
          })
          return
        }
        if ((this.sessions.get(key) ?? null) !== existing) {
          this.refuseProvenControl(
            socket,
            refused,
            RELAY_CLOSE_CODE.PEER_DROPPED,
            'control activation superseded'
          )
          return
        }
        await this.activateCurrent(
          socket,
          identity,
          existing,
          generation,
          rebind,
          assignmentEpoch,
          appVersion,
          connectionInclusionWatermark,
          reserved
        )
      })
    this.activationQueues.set(key, activation)
    const cleanup = (): void => {
      release()
      if (this.activationQueues.get(key) === activation) this.activationQueues.delete(key)
    }
    void activation.then(cleanup, cleanup)
    return activation
  }

  private async activateCurrent(
    socket: WebSocket,
    identity: RelayTokenClaims,
    existing: HostSession | null,
    generation: number,
    rebind: boolean,
    assignmentEpoch: number,
    appVersion: string,
    connectionInclusionWatermark?: number,
    reserved?: { reservedBy?: string }
  ): Promise<void> {
    const refused = { relayHostId: identity.relayHostId, generation, appVersion }
    let controlActivityId: string | null = null
    // Admitted from memory, but the cell left reserve mode before the proof landed: lease now.
    if (this.config.role === 'cell' && !(reserved && this.reserveMode())) {
      try {
        controlActivityId = await this.assignments.activateControl(
          { userId: identity.sub, relayHostId: identity.relayHostId },
          {
            cellId: this.config.cellId,
            assignmentEpoch,
            generation,
            connectionInclusionWatermark,
            idleRegionalRehome:
              this.hostCapabilities.get(socket)?.has(RELAY_HOST_CAPABILITY_IDLE_REGIONAL_REHOME) ??
              false,
            cellIncarnation: this.cellIncarnation
          }
        )
        await this.assignments.markMigrationTargetRegistered(
          { userId: identity.sub, relayHostId: identity.relayHostId },
          { cellId: this.config.cellId, assignmentEpoch }
        )
      } catch (error) {
        // A failure after activateControl succeeded must not strand the
        // acquired control activity until lease expiry.
        if (controlActivityId) {
          this.releaseActivityBestEffort(
            { userId: identity.sub, relayHostId: identity.relayHostId },
            controlActivityId
          )
        }
        this.refuseProvenControl(
          socket,
          refused,
          RELAY_CLOSE_CODE.WRONG_CELL,
          'assignment changed during host proof',
          postProofCloseCause(error, isRelayDatabaseTransientError)
        )
        return
      }
    }
    if (this.draining || socket.readyState !== socket.OPEN) {
      if (controlActivityId) {
        this.releaseActivityBestEffort(
          { userId: identity.sub, relayHostId: identity.relayHostId },
          controlActivityId
        )
      }
      if (socket.readyState === socket.OPEN) {
        this.refuseProvenControl(socket, refused, RELAY_CLOSE_CODE.DRAINING, 'relay draining')
      } else {
        this.postProofCloses.record({
          ...refused,
          code: null,
          reason: 'host closed during activation'
        })
      }
      return
    }
    // Recheck after awaited activation: orphan/drain may remove existing or another activation take its generation. Reviving it creates connected, listed ghosts outside the map; redial instead.
    const key = this.key(identity.sub, identity.relayHostId)
    if (
      (this.sessions.get(key) ?? null) !== existing ||
      (!rebind && generation <= (this.generationFloors.get(key) ?? 0))
    ) {
      if (controlActivityId) {
        this.releaseActivityBestEffort(
          { userId: identity.sub, relayHostId: identity.relayHostId },
          controlActivityId
        )
      }
      this.refuseProvenControl(socket, refused, RELAY_CLOSE_CODE.PEER_DROPPED, 'control activation superseded')
      return
    }
    if (existing) this.observer.recordReconnect()
    if (rebind && existing) {
      const previousSocket = existing.socket
      if (existing.orphanTimer) clearTimeout(existing.orphanTimer)
      existing.orphanTimer = null
      existing.authorityRevision += 1
      existing.assignmentEpoch = assignmentEpoch
      // A memory-admitted control rebound through the database now holds a lease (the same
      // id today, since a rebind keeps its generation).
      if (controlActivityId) existing.controlActivityId = controlActivityId
      existing.socket = socket
      // Use the newly verified expiry or predecessor’s expired token would close every successful resume at the next heartbeat.
      if (identity.exp > existing.identity.exp) existing.identity = identity
      existing.state = existing.regionalDrainAttemptId ? 'drain-only' : 'active'
      existing.appVersion = appVersion
      existing.leaseExpiresAt = this.controlLeaseExpiresAt()
      existing.lastPongAt = this.now()
      existing.pendingPingAt = null
      existing.activityRenewalDueAt = this.now() + RELAY_PROTOCOL_LIMITS.controlPingIntervalMs
      this.wireActiveControl(existing)
      this.sendHelloAck(existing)
      this.demotedSeats.delete(this.key(identity.sub, identity.relayHostId))
      this.appendSeatChange(existing, 'join', undefined, reserved?.reservedBy)
      if (existing.regionalDrainAttemptId) this.reassertRegionalDrain(existing)
      previousSocket?.close(RELAY_CLOSE_CODE.PEER_DROPPED, 'control rebound')
      return
    }
    if (existing) {
      existing.state = 'closed'
      if (existing.heartbeatTimer) clearInterval(existing.heartbeatTimer)
      if (existing.orphanTimer) clearTimeout(existing.orphanTimer)
      if (existing.regionalDrainTimer) clearTimeout(existing.regionalDrainTimer)
      existing.heartbeatTimer = null
      existing.orphanTimer = null
      existing.regionalDrainTimer = null
      existing.closingCounts ??= {
        splices: existing.activeSplices.size,
        pending: existing.pendingConns.size
      }
      for (const close of existing.activeSplices.values()) close()
      for (const pending of existing.pendingConns.values()) {
        this.forgetPendingConnOwner(existing, pending.connId)
        clearTimeout(pending.attachTimer)
        pending.capacityReservation?.release()
        this.failReservationBestEffort(pending.reservation)
        if (pending.credentialActivityId) {
          this.releaseActivityBestEffort(
            {
              userId: pending.reservation.userId,
              relayHostId: pending.reservation.relayHostId
            },
            pending.credentialActivityId
          )
        }
        this.rejectClient(pending.client, RELAY_CLOSE_CODE.PEER_DROPPED)
      }
      existing.socket?.close(RELAY_CLOSE_CODE.PEER_DROPPED, 'replaced by a newer generation')
      void this.releaseControlActivity(existing)
    }
    const session: HostSession = {
      identity,
      relayHostId: identity.relayHostId,
      generation,
      assignmentEpoch,
      controlActivityId,
      controlResumeSecret: randomBytes(32).toString('base64url'),
      appVersion,
      state: 'active',
      socket,
      controlWiredAt: this.now(),
      leaseExpiresAt: this.controlLeaseExpiresAt(),
      orphanTimer: null,
      heartbeatTimer: null,
      lastPongAt: this.now(),
      pendingPingAt: null,
      controlRttSamplesMs: [],
      controlRttLoggedAt: null,
      authorityRevision: 0,
      activityRenewalDueAt: this.now() + RELAY_PROTOCOL_LIMITS.controlPingIntervalMs,
      activityRenewalAttempt: 0,
      activityRenewalCompletedAttempt: 0,
      activeConnIds: new Set(),
      activeSplices: new Map(),
      pendingConns: new Map(),
      closingCounts: null,
      regionalDrainAttemptId: null,
      regionalDrainTimer: null,
      regionalDrainExpiresAt: null
    }
    const sessionKey = this.key(identity.sub, identity.relayHostId)
    // A host that proved itself again is not signed out, whatever it said last.
    this.hostCloseReasons.forget(sessionKey)
    this.sessions.set(sessionKey, session)
    this.recordGenerationFloor(sessionKey, generation)
    this.demotedSeats.delete(sessionKey)
    this.wireActiveControl(session)
    this.sendHelloAck(session)
    this.appendSeatChange(session, 'join', undefined, reserved?.reservedBy)
  }

  private refuseProvenControl(
    socket: WebSocket,
    refused: { relayHostId: string; generation: number; appVersion: string },
    code: number,
    reason: string,
    cause?: PostProofCloseCause,
    hungUpReason = 'host closed during activation'
  ): void {
    // A host that already hung up got no close frame from us; log what happened instead.
    const open = socket.readyState === socket.OPEN
    socket.close(code, reason)
    this.postProofCloses.record(
      open ? { ...refused, code, reason, cause } : { ...refused, code: null, reason: hungUpReason }
    )
  }

  seatFeed(sinceSeq: number | null): CellSeatFeedPage {
    this.sweepSeatDrift()
    return { ...this.seatLog.read(sinceSeq), seats: this.seatLog.seatCount() }
  }

  // Every director mirrors this feed, so it must list exactly the live sessions. Swept on a
  // director's poll, since only directors read it; drift seen twice in a row is repaired.
  private sweepSeatDrift(): void {
    if (!this.seatDrift.due(this.now())) return
    const found = new Map<string, () => void>()
    for (const seat of this.seatLog.seatList()) {
      const session = this.get(seat)
      const reason = unbackedSeatReason(seat, session)
      if (!reason) continue
      const id = JSON.stringify(['seat', seat.userId, seat.relayHostId, seat.epoch, seat.generation, seat.joinedAt])
      found.set(id, () => this.repairSeatDrift(seat, session, reason, 'sweep'))
    }
    for (const session of this.sessions.values()) {
      if (!liveSeatSession(session) || this.seatLog.seatOf(session.identity.sub, session.relayHostId)) continue
      const id = JSON.stringify(['session', session.identity.sub, session.relayHostId, session.generation])
      found.set(id, () => {
        this.appendSeatChange(session, 'join')
        this.logSeatDrift(session.relayHostId, { kind: 'unlisted-session', via: 'sweep', sessionEpoch: session.assignmentEpoch })
      })
    }
    for (const id of this.seatDrift.confirm([...found.keys()])) found.get(id)!()
  }

  // Leaves the stale seat as moved (no rejoin from memory at its epoch), then lists the live
  // session, if any, as it really is. The leave carries the stale seat's own generation, so the
  // generation rule cannot drop it.
  private repairSeatDrift(
    seat: CellSeat,
    session: HostSession | null,
    reason: UnbackedSeatReason,
    via: 'sweep' | 'demote'
  ): void {
    this.seatLog.append({
      kind: 'leave',
      userId: seat.userId,
      relayHostId: seat.relayHostId,
      epoch: seat.epoch,
      generation: seat.generation,
      closeCode: RELAY_CLOSE_CODE.WRONG_CELL,
      at: this.now()
    })
    const relisted = session !== null && liveSeatSession(session)
    if (relisted) this.appendSeatChange(session, 'join')
    this.logSeatDrift(seat.relayHostId, {
      kind: 'unbacked-seat',
      via,
      reason,
      seatEpoch: seat.epoch,
      seatGeneration: seat.generation,
      seatAgeMs: this.now() - seat.joinedAt,
      ...(session
        ? { sessionEpoch: session.assignmentEpoch, sessionGeneration: session.generation, sessionState: session.state }
        : {}),
      relisted
    })
  }

  private recordGenerationFloor(key: string, generation: number): void {
    this.generationFloors.delete(key)
    this.generationFloors.set(key, generation)
    if (this.generationFloors.size > GENERATION_FLOOR_MAX_HOSTS) {
      const oldest = this.generationFloors.keys().next().value
      if (oldest !== undefined) this.generationFloors.delete(oldest)
    }
  }

  private logSeatDrift(relayHostId: string, detail: Record<string, unknown>): void {
    console.warn(
      JSON.stringify({
        event: 'orca_relay_cell_seat_log_drift',
        ...this.logIdentity(),
        relayHostIdDigest: relayHostLogDigest(relayHostId),
        ...detail
      })
    )
  }

  private appendSeatChange(
    session: HostSession,
    kind: CellSeatChange['kind'],
    closeCode?: number,
    reservedBy?: string
  ): void {
    this.seatLog.append({
      kind,
      userId: session.identity.sub,
      relayHostId: session.relayHostId,
      epoch: session.assignmentEpoch,
      generation: session.generation,
      ...(kind === 'join' && (session.state === 'active' || session.state === 'drain-only')
        ? { state: session.state }
        : {}),
      ...(closeCode === undefined ? {} : { closeCode }),
      ...(reservedBy === undefined ? {} : { reservedBy }),
      at: this.now()
    })
  }

  // Only a seated host's transition is a feed change; an orphaned one already left.
  private markSeatDrainOnly(session: HostSession): void {
    const changed = session.state !== 'drain-only'
    session.state = 'drain-only'
    if (changed && session.socket) this.appendSeatChange(session, 'drain-only')
  }

  // A refreshed token lifts an auth-expiry drain-only; a regional drain is never lifted here.
  private markSeatActive(session: HostSession): void {
    const changed = session.state !== 'active'
    session.state = 'active'
    if (changed && session.socket) this.appendSeatChange(session, 'active')
  }

  private wireActiveControl(session: HostSession): void {
    const socket = session.socket!
    const wiredAt = this.now()
    session.controlWiredAt = wiredAt
    // Capture build per socket before rebind updates session.appVersion; predecessor’s later close must not log successor’s build.
    const appVersion = session.appVersion
    let socketError: string | null = null
    // Why: an unhandled ws 'error' (e.g. an oversize control frame) would
    // otherwise throw process-wide; the message also explains the close below.
    socket.on('error', (error) => {
      socketError ??= error.message
    })
    socket.once('close', (code, reason) => {
      this.observer.recordControlClose?.(code)
      // Guarded on identity: a predecessor retired by a rebind must not stamp a
      // cause onto the live session that replaced it.
      if (session.socket === socket) {
        const seatKey = this.key(session.identity.sub, session.relayHostId)
        this.hostCloseReasons.record(seatKey, reason)
        // However it closed, a demoted seat was moved: it may not rejoin here from memory.
        const demoted = this.demotedSeats.get(seatKey) === socket
        if (demoted) this.demotedSeats.delete(seatKey)
        this.appendSeatChange(session, 'leave', demoted ? RELAY_CLOSE_CODE.WRONG_CELL : code)
      }
      // One line per control close makes reconnect churners attributable by
      // host digest without exposing the raw relay host id.
      console.warn(
        `[orca-relay] control closed host=${relayHostLogDigest(session.relayHostId)}` +
          ` gen=${session.generation} state=${session.state} ageMs=${this.now() - wiredAt}` +
          ` app=${JSON.stringify(printableCloseReason(appVersion))}` +
          ` splices=${session.closingCounts?.splices ?? session.activeSplices.size}` +
          ` pending=${session.closingCounts?.pending ?? session.pendingConns.size}` +
          ` code=${code} reason=${JSON.stringify(printableCloseReason(reason))}` +
          (socketError === null
            ? ''
            : ` error=${JSON.stringify(printableCloseReason(socketError))}`)
      )
    })
    socket.on('message', (raw, isBinary) => {
      if (isBinary || (session.state !== 'active' && session.state !== 'drain-only')) return
      try {
        const parsed = JSON.parse(raw.toString()) as Record<string, unknown>
        if (parsed.type === 'pong') {
          session.lastPongAt = this.now()
          this.recordControlRtt(session, parsed.t)
          return
        }
        if (parsed.type === 'auth-refresh') {
          // Close the socket the message arrived on: after a rebind,
          // session.socket already points at the successor.
          this.guardSessionTask(
            () => this.acceptRefresh(session, socket, raw),
            socket,
            'auth refresh'
          )
          return
        }
        this.guardSessionTask(
          () => this.acceptControlCommand(session, parsed.type, raw),
          socket,
          'control command'
        )
      } catch {
        socket.close(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid control JSON')
      }
    })
    socket.once('close', () => {
      if (session.socket !== socket || session.state === 'closed') return
      session.socket = null
      session.state = session.regionalDrainAttemptId ? 'drain-only' : 'orphaned'
      if (session.heartbeatTimer) clearInterval(session.heartbeatTimer)
      session.heartbeatTimer = null
      session.orphanTimer = setTimeout(() => {
        session.state = 'closed'
        for (const close of session.activeSplices.values()) close()
        for (const connId of session.pendingConns.keys()) {
          this.forgetPendingConnOwner(session, connId)
        }
        const key = this.key(session.identity.sub, session.relayHostId)
        if (this.sessions.get(key) === session) this.sessions.delete(key)
        void this.releaseControlActivity(session)
      }, CONTROL_CONTINUITY_LIMITS.orphanGraceMs)
    })
    if (session.heartbeatTimer) clearInterval(session.heartbeatTimer)
    session.heartbeatTimer = setInterval(
      () => this.heartbeat(session),
      RELAY_PROTOCOL_LIMITS.controlPingIntervalMs
    )
  }

  private async acceptRefresh(session: HostSession, socket: WebSocket, raw: RawData): Promise<void> {
    const release = this.beginIdleWork(session.relayHostId)
    if (!release) {
      socket.close(RELAY_CLOSE_CODE.DRAINING, 'resolve-director')
      return
    }
    try {
      await this.acceptRefreshUnfenced(session, socket, raw)
    } finally {
      release()
    }
  }

  private async acceptRefreshUnfenced(
    session: HostSession,
    socket: WebSocket,
    raw: RawData
  ): Promise<void> {
    const parsed = AuthRefreshSchema.safeParse(payload(raw, 'auth-refresh'))
    if (!parsed.success) return
    const refreshed = await this.verifyRelayToken(parsed.data.relayJwt)
    if (!refreshed || !sameHostIdentity(session.identity, refreshed)) {
      socket.close(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'refresh identity changed')
      return
    }
    if (refreshed.exp > session.identity.exp) session.identity = refreshed
    if (!session.regionalDrainAttemptId) this.markSeatActive(session)
  }

  private heartbeat(session: HostSession): void {
    const key = this.key(session.identity.sub, session.relayHostId)
    if (this.sessions.get(key) !== session || session.state === 'closed') {
      if (session.heartbeatTimer) clearInterval(session.heartbeatTimer)
      session.heartbeatTimer = null
      return
    }
    const now = this.now()
    if (!session.socket) return
    const controlActivityId = session.controlActivityId
    if (controlActivityId && now >= session.activityRenewalDueAt) {
      const attempt = ++session.activityRenewalAttempt
      const startedAt = now
      const socket = session.socket
      const authorityRevision = session.authorityRevision
      const current = (): boolean =>
        this.sessions.get(key) === session &&
        session.state !== 'closed' &&
        session.socket === socket &&
        socket.readyState === socket.OPEN &&
        session.controlActivityId === controlActivityId &&
        session.authorityRevision === authorityRevision &&
        attempt > session.activityRenewalCompletedAttempt
      void this.controlRenewals
        .enqueue({
          identity: { userId: session.identity.sub, relayHostId: session.relayHostId },
          activityId: controlActivityId,
          cellId: this.config.cellId,
          expiresAt: startedAt + CONTROL_ACTIVITY_LEASE_MS
        })
        .then(() => {
          if (!current()) return
          session.activityRenewalCompletedAttempt = attempt
          session.activityRenewalDueAt = startedAt + CONTROL_ACTIVITY_RENEWAL_INTERVAL_MS
        })
        .catch(async (error: unknown) => {
          if (!current()) return
          if (error instanceof Error && error.message === 'assignment_not_found') {
            socket.close(RELAY_CLOSE_CODE.DRAINING, 'control assignment missing')
            return
          }
          if (error instanceof Error && error.message === 'activity_cell_not_authoritative') {
            // Completion fences a late drain-only heartbeat after all source work is gone.
            session.socket?.close(RELAY_CLOSE_CODE.DRAINING, 'control migration completed')
            return
          }
          if (error instanceof Error && error.message === 'control_activity_not_found') {
            if (
              this.sessions.get(key) !== session ||
              session.state === 'closed' ||
              !session.socket
            ) {
              return
            }
            try {
              await this.assignments.acquireActivity(
                { userId: session.identity.sub, relayHostId: session.relayHostId },
                {
                  activityId: controlActivityId,
                  kind: 'control',
                  cellId: this.config.cellId
                }
              )
              if (!current()) {
                // A replaced activity must not remain leased after its owner disappears.
                if (
                  !this.sessions.get(key) ||
                  this.sessions.get(key)?.controlActivityId !== controlActivityId
                ) {
                  this.releaseActivityBestEffort(
                    { userId: session.identity.sub, relayHostId: session.relayHostId },
                    controlActivityId
                  )
                }
                return
              }
              this.observer.recordControlActivityRecovery?.(true)
            } catch (acquireError: unknown) {
              if (!current()) return
              this.observer.recordControlActivityRecovery?.(false)
              if (
                acquireError instanceof Error &&
                acquireError.message === 'activity_cell_not_authoritative'
              ) {
                session.socket?.close(RELAY_CLOSE_CODE.DRAINING, 'control migration completed')
                return
              }
              console.warn('[orca-relay] control activity recovery failed')
            }
            return
          }
          if (error instanceof Error && error.message === 'control_activity_moved') {
            session.socket?.close(RELAY_CLOSE_CODE.DRAINING, 'control activity moved')
            return
          }
          if (error instanceof Error && error.message === 'assignment_lock_unavailable') {
            // SKIP LOCKED defers this host, not the batch; next tick 15s vs 105s lease is safe, and flush metrics already count it.
            return
          }
          console.warn('[orca-relay] control activity renewal failed')
        })
        // Terminal handler: a throw inside the async catch above (e.g. a
        // future await) must not become a process-killing rejection.
        .catch(() => {
          console.warn('[orca-relay] control activity renewal handling failed')
        })
    }
    if (now - session.lastPongAt > 75_000) {
      session.socket.close(RELAY_CLOSE_CODE.PEER_DROPPED, 'control silence timeout')
      return
    }
    const expiresAt = session.identity.exp * 1000
    if (now > expiresAt + CONTROL_CONTINUITY_LIMITS.expiredAuthExistingSpliceGraceMs) {
      session.socket.close(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'relay authorization expired')
      return
    }
    if (now > expiresAt) this.markSeatDrainOnly(session)
    if (now > session.leaseExpiresAt) {
      send(session.socket, 'drain', { graceMs: 0, recovery: 'resolve-director' })
      session.socket.close(RELAY_CLOSE_CODE.DRAINING, 'control lease expired')
      return
    }
    session.pendingPingAt = now
    send(session.socket, 'ping', { t: now })
  }

  private sendHelloAck(session: HostSession): void {
    if (!session.socket) return
    // Capability-gate pairing/device details: hosts missing conn-open otherwise cannot dial pending connections, while legacy decoders reject new fields.
    const details = this.hostCapabilities
      .get(session.socket)
      ?.has(RELAY_HOST_CAPABILITY_PENDING_CONN_DETAILS)
    send(session.socket, 'host-hello-ack', {
      v: 1,
      generation: session.generation,
      controlResumeSecret: session.controlResumeSecret,
      leaseExpiresAt: session.leaseExpiresAt,
      activeConnIds: [...session.activeConnIds],
      pendingConns: [...session.pendingConns.values()].map((pending) => ({
        connId: pending.connId,
        connTicket: pending.connTicket,
        ...(details
          ? {
              kind: pending.reservation.credentialKind,
              relayDeviceId: pending.reservation.relayDeviceId
            }
          : {})
      }))
    })
  }

  private closeDrainedSession(session: HostSession, sendDrainFirst = false): void {
    if (session.state === 'closed') return
    const forcedConnections = session.activeConnIds.size + session.pendingConns.size
    if (forcedConnections > 0) {
      console.warn(
        JSON.stringify({
          event: 'orca_relay_host_drain_forced_close',
          ...this.logIdentity(),
          ...this.sessionPlacementLogFields(session),
          relayHostIdDigest: relayHostLogDigest(session.relayHostId),
          reason: this.draining ? 'emergency' : 'regional-deadline',
          forcedConnections,
          splices: session.activeSplices.size,
          pending: session.pendingConns.size
        })
      )
    }
    if (session.heartbeatTimer) clearInterval(session.heartbeatTimer)
    if (session.orphanTimer) clearTimeout(session.orphanTimer)
    if (session.regionalDrainTimer) clearTimeout(session.regionalDrainTimer)
    session.heartbeatTimer = null
    session.orphanTimer = null
    session.regionalDrainTimer = null
    session.regionalDrainExpiresAt = null
    session.closingCounts ??= {
      splices: session.activeSplices.size,
      pending: session.pendingConns.size
    }
    for (const close of session.activeSplices.values()) {
      close(RELAY_CLOSE_CODE.DRAINING, 'relay draining')
    }
    const releases: Promise<void>[] = []
    for (const pending of session.pendingConns.values()) {
      this.forgetPendingConnOwner(session, pending.connId)
      clearTimeout(pending.attachTimer)
      pending.capacityReservation?.release()
      this.failReservationBestEffort(pending.reservation)
      if (pending.credentialActivityId) {
        releases.push(
          this.releaseActivitySettled(
            {
              userId: pending.reservation.userId,
              relayHostId: pending.reservation.relayHostId
            },
            pending.credentialActivityId
          )
        )
      }
      this.rejectClient(pending.client, RELAY_CLOSE_CODE.DRAINING)
    }
    session.pendingConns.clear()
    session.state = 'closed'
    const key = this.key(session.identity.sub, session.relayHostId)
    if (this.sessions.get(key) === session) this.sessions.delete(key)
    const controlRelease = this.releaseControlActivity(session)
    if (controlRelease) {
      releases.push(controlRelease)
    }
    const socket = session.socket
    if (!socket) {
      return
    }
    const close = (): void => {
      if (sendDrainFirst && socket.readyState === socket.OPEN) {
        send(socket, 'drain', { graceMs: 0, recovery: 'resolve-director' })
      }
      closeRelayWebSocket(socket, RELAY_CLOSE_CODE.DRAINING, 'resolve configured director')
    }
    if (releases.length === 0) {
      close()
      return
    }
    // Release before close triggers redial; queued splice releases land first too. Bound the wait so stuck releases still close.
    const startedAt = this.now()
    void settledWithin(Promise.all(releases), DRAIN_RELEASE_BEFORE_CLOSE_MS).then((settled) => {
      if (!settled) {
        console.warn(
          JSON.stringify({
            event: 'orca_relay_host_drain_release_slow',
            ...this.logIdentity(),
            relayHostIdDigest: relayHostLogDigest(session.relayHostId),
            waitedMs: this.now() - startedAt
          })
        )
      }
      close()
    })
  }

  private reassertRegionalDrain(session: HostSession): void {
    this.markSeatDrainOnly(session)
    if (!session.socket) return
    send(session.socket, 'drain', {
      graceMs: Math.max(0, (session.regionalDrainExpiresAt ?? this.now()) - this.now()),
      recovery: 'resolve-director'
    })
  }

  private key(userId: string, hostId: string): string {
    return `${userId}\0${hostId}`
  }

  private async acceptControlCommand(
    session: HostSession,
    type: unknown,
    raw: RawData
  ): Promise<void> {
    const release = this.beginIdleWork(session.relayHostId)
    if (!release) {
      session.socket?.close(RELAY_CLOSE_CODE.DRAINING, 'resolve-director')
      return
    }
    try {
      await this.acceptControlCommandUnfenced(session, type, raw)
    } finally {
      release()
    }
  }

  private async acceptControlCommandUnfenced(
    session: HostSession,
    type: unknown,
    raw: RawData
  ): Promise<void> {
    if (typeof type !== 'string' || !session.socket) return
    try {
      const identity = { userId: session.identity.sub, relayHostId: session.relayHostId }
      if (type === 'invite-create') {
        if (session.state !== 'active') throw new Error('authorization_expired')
        const request = InviteCreateSchema.parse(payload(raw, type))
        const activityId = `invite-offer:${request.reqId}`
        if (this.config.role === 'cell') {
          await this.assignments.acquireActivity(identity, {
            activityId,
            kind: 'invite',
            cellId: this.config.cellId
          })
        }
        let invite
        try {
          invite = await this.store.createInvite(identity, request.relayDeviceId)
          if (this.config.role === 'cell') {
            await this.assignments.acquireActivity(identity, {
              activityId,
              kind: 'invite',
              cellId: this.config.cellId,
              expiresAt: invite.expiresAt
            })
          }
        } catch (error) {
          if (this.config.role === 'cell') {
            await this.assignments.releaseActivity(identity, activityId)
          }
          throw error
        }
        send(session.socket, 'invite-created', { reqId: request.reqId, ...invite })
        return
      }
      if (type === 'device-credential-install') {
        const request = DeviceCredentialInstallSchema.parse(payload(raw, type))
        if (session.state !== 'active' && request.authorization.mode === 'authenticated-direct') {
          throw new Error('authorization_expired')
        }
        const installActivityId = `install:${request.reqId}`
        if (this.config.role === 'cell') {
          await this.assignments.acquireActivity(identity, {
            activityId: installActivityId,
            kind: 'install',
            cellId: this.config.cellId
          })
        }
        let result
        try {
          if (request.authorization.mode === 'authenticated-direct') {
            await this.store.recordDirectAuthorization({
              ...identity,
              relayDeviceId: request.relayDeviceId,
              directAuthId: request.authorization.directAuthId,
              owningControlGeneration: session.generation,
              deadline: this.now() + RELAY_PROTOCOL_LIMITS.resumeConfirmationDeadlineMs
            })
          }
          result = await this.store.installCredential({
            ...identity,
            ...request,
            owningControlGeneration: session.generation
          })
        } finally {
          if (this.config.role === 'cell') {
            await this.assignments.releaseActivity(identity, installActivityId)
          }
        }
        if (request.authorization.mode === 'relay-basis') {
          await this.assignments.releaseActivity(
            identity,
            `invite:${request.authorization.basisConnId}`
          )
        }
        send(session.socket, 'device-credential-installed', result)
        return
      }
      if (type === 'device-credential-install-status') {
        const request = DeviceCredentialInstallStatusSchema.parse(payload(raw, type))
        const result = await this.store.installStatus({ ...identity, ...request })
        send(session.socket, 'device-credential-install-status-result', {
          v: 1,
          reqId: request.reqId,
          state: result ? 'committed' : 'not-found',
          ...(result ? { result } : {})
        })
        return
      }
      if (type === 'device-resume-confirm') {
        const request = DeviceResumeConfirmSchema.parse(payload(raw, type))
        const confirm = { ...identity, ...request, owningControlGeneration: session.generation }
        const phonePath = this.memoryConfirmations.owns(confirm) ? 'memory' : 'db'
        let result
        try {
          result =
            phonePath === 'memory'
              ? await this.memoryConfirmations.confirm(confirm)
              : await this.store.confirmResume(confirm)
        } catch (error) {
          this.recordConfirmFailure(error, phonePath)
          throw error
        }
        // After a committed confirm: a failed release is not a failed confirm.
        if (phonePath === 'db') {
          await this.assignments.releaseActivity(identity, `confirmation:${request.basisConnId}`)
        }
        send(session.socket, 'device-resume-confirmed', result)
        return
      }
      if (type === 'device-revoke') {
        const request = DeviceRevokeSchema.parse(payload(raw, type))
        await this.store.revoke(identity, request.relayDeviceId)
        send(session.socket, 'device-revoked', { reqId: request.reqId })
        return
      }
      this.sendControlError(session, undefined, 'unknown_control_message')
    } catch (error) {
      const reqId = (() => {
        const candidate = payload(raw, type)
        return typeof candidate === 'object' && candidate && 'reqId' in candidate
          ? String(candidate.reqId)
          : undefined
      })()
      this.sendControlError(session, reqId, controlErrorCode(type, error))
    }
  }

  private recordRenewalFailure(error: unknown): void {
    this.observer.recordResumeRenewalFailure?.()
    this.phoneConnections.renewalFailed(databaseCause(error))
  }

  // Never the raw message as a key: pg errors can carry the database URL.
  private recordConfirmFailure(error: unknown, phonePath: 'db' | 'memory'): void {
    const code = error instanceof RelayStoreError ? error.code : databaseCause(error)
    this.observer.recordResumeConfirmFailure?.(code)
    this.phoneConnections.confirmFailed(code, phonePath)
  }

  private recordAttachDeadline(session: HostSession, reservation: CredentialReservation): void {
    const now = this.now()
    const msSinceLastPong = now - session.lastPongAt
    this.observer.recordPhoneAttachDeadline?.()
    this.phoneConnections.attachDeadline(session.relayHostId, {
      credentialKind: reservation.credentialKind,
      msSinceLastPong,
      pingOutstanding: session.pendingPingAt !== null,
      controlAgeMs: now - session.controlWiredAt,
      controlRttMs: session.controlRttSamplesMs.at(-1) ?? null,
      pong: msSinceLastPong > RELAY_PROTOCOL_LIMITS.controlPingIntervalMs ? 'stale' : 'fresh'
    })
  }

  private sendControlError(session: HostSession, reqId: string | undefined, code: string): void {
    if (session.socket) send(session.socket, 'control-error', { ...(reqId ? { reqId } : {}), code })
  }

  // Put closeReason only on WebSocket close; shipped strict relay-hello parsers reject unknown keys but tolerate unknown close reasons.
  private rejectClient(
    socket: WebSocket,
    code: number,
    closeReason?: RelayHostCloseReason | RelayPhoneCloseReason | null
  ): void {
    this.observer.recordPhoneRejection?.(code)
    send(socket, 'relay-hello', { ok: false, code })
    closeRelayWebSocket(socket, code, closeReason ?? 'relay connection rejected')
  }

  private releaseControlActivity(session: HostSession): Promise<void> | undefined {
    if (!session.controlActivityId) {
      return undefined
    }
    return this.releaseActivitySettled(
      { userId: session.identity.sub, relayHostId: session.relayHostId },
      session.controlActivityId
    )
  }

  private releaseActivityBestEffort(identity: RelayIdentityKey, activityId: string): void {
    void this.releaseActivitySettled(identity, activityId)
  }

  // Never rejects, so a caller may wait on it without handling the failure again.
  private async releaseActivitySettled(
    identity: RelayIdentityKey,
    activityId: string
  ): Promise<void> {
    try {
      await this.assignments.releaseActivity(identity, activityId)
    } catch {
      // Why: expiry cleanup is the durable fallback; a transient SQL failure while
      // closing a socket must not become an unhandled rejection that kills the cell.
      console.warn('[orca-relay] activity release deferred to lease cleanup')
    }
  }

  private failReservationBestEffort(reservation: CredentialReservation): void {
    // Why: reservation deadlines and basis cleanup are durable recovery paths;
    // transient SQL errors during socket callbacks must stay process-contained.
    void this.store.failReservation(reservation).catch(() => {
      console.warn('[orca-relay] reservation release deferred to credential cleanup')
    })
  }

  // A memory resume's basis is the cell's own record; every other basis is a Postgres row.
  private openMemoryBasis(
    pending: PendingConnection,
    connId: string,
    owningControlGeneration: number,
    deadline: number
  ): void {
    const { reservation } = pending
    if (reservation.acceptedCredentialVersion === undefined || reservation.acceptedAs === undefined) {
      throw new Error('memory basis needs an accepted resume credential')
    }
    this.memoryConfirmations.open({
      basisConnId: connId,
      userId: reservation.userId,
      relayHostId: reservation.relayHostId,
      relayDeviceId: reservation.relayDeviceId,
      acceptedCredentialVersion: reservation.acceptedCredentialVersion,
      acceptedAs: reservation.acceptedAs,
      owningControlGeneration,
      deadline
    })
  }

  private closeBasis(pending: PendingConnection, connId: string): void {
    if (pending.phonePath === 'memory') this.memoryConfirmations.close(connId)
    else this.deactivateBasisBestEffort(connId)
  }

  private deactivateBasisBestEffort(connId: string): void {
    void this.store.deactivateBasis(connId).catch(() => {
      console.warn('[orca-relay] basis deactivation deferred to credential cleanup')
    })
  }
}

export type RelayIdentityKey = { userId: string; relayHostId: string }

// Intentional throws are store codes or slugs; anything else could carry the database URL.
function controlErrorCode(type: string, error: unknown): string {
  if (error instanceof RelayStoreError) return error.code
  const slug = relayErrorSlug(error)
  if (slug) return slug
  console.warn(`[orca-relay] control ${type} failed: ${describeRelayFailure(error)}`)
  return isRelayDatabaseTransientError(error) ? 'database_transient' : 'control_operation_failed'
}

function databaseCause(error: unknown): PhoneDatabaseCause {
  return isRelayDatabaseTransientError(error) ? 'database_transient' : 'error'
}

// A session the feed must list: it holds its socket and is seated, active or draining.
function liveSeatSession(session: HostSession): boolean {
  return session.socket !== null && (session.state === 'active' || session.state === 'drain-only')
}

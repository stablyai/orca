import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import { HostHelloSchema } from '@orca-cloud/relay-contract/control-messages'
import type WebSocket from 'ws'
import type { AssignmentLeaseShadow } from '../../assignment/assignment-lease-shadow.js'
import type { RelayTokenClaims } from '../../authentication/relay-token-verifier.js'
import type {
  HostPreAuthOutcome,
  HostPreAuthPath
} from '../../observability/relay-observability.js'
import { inReserveMode } from './cell-reserve-admission.js'
import type { ControlActivations } from './control-activations.js'
import { framePayload, guardSessionTask, readControlFrame, sendFrame } from './control-frames.js'
import type { HostCapabilities } from './host-capabilities.js'
import {
  createHostChallenge,
  decodeHostPublicKey,
  HOST_CHALLENGE_TTL_MS,
  type HostHello,
  relayHostIdOf
} from './host-challenge.js'
import type { HostDrains } from './host-drains.js'
import { sameHostIdentity } from './host-session.js'
import { hostSessionKey, type HostSessionContext } from './host-session-context.js'
import type { HostSessions } from './host-sessions.js'
import type { IdleCutovers } from './idle-cutovers.js'
import type { ReserveSeating } from './reserve-seating.js'

// Records one host control's pre-auth time, from the cell accepting the WebSocket to the
// hello's admission and proof being decided, exactly once.
type SettlePreAuth = (outcome: HostPreAuthOutcome, path: HostPreAuthPath) => void

// A control whose host has not proved its key yet.
type UnprovenControl = {
  socket: WebSocket
  identity: RelayTokenClaims
  settlePreAuth: SettlePreAuth
  connectionInclusionWatermark?: number
  assignmentLease?: string
}

// The hello's admission: which check decided it, and the booking it used up, if any.
type HelloAdmission = {
  path: HostPreAuthPath
  reserved?: { reservedBy?: string }
}

const preAuthEnded =
  (settle: SettlePreAuth, path: HostPreAuthPath) =>
  (how: 'timeout' | 'closed'): void =>
    settle(how === 'timeout' ? 'refused' : 'abandoned', path)

// A new control's hello, the check that this cell serves its host, and the proof of its key.
export class HostProofs {
  constructor(
    private readonly context: HostSessionContext,
    private readonly assignmentLeaseShadow: AssignmentLeaseShadow | undefined,
    private readonly sessions: HostSessions,
    private readonly capabilities: HostCapabilities,
    private readonly idleCutovers: IdleCutovers,
    private readonly drains: HostDrains,
    private readonly reserveSeating: ReserveSeating,
    private readonly activations: ControlActivations
  ) {}

  accept(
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
    if (this.idleCutovers.inProgress(identity.relayHostId)) {
      refuse(RELAY_CLOSE_CODE.WRONG_CELL, 'idle cutover in progress')
      return
    }
    if (hostCapabilities?.size) {
      this.capabilities.remember(socket, hostCapabilities)
    }
    if (this.drains.isCellDraining()) {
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
        guardSessionTask(
          () =>
            this.receiveHello(
              { socket, identity, settlePreAuth, connectionInclusionWatermark, assignmentLease },
              framePayload(raw, 'host-hello')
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
    const { observer, now } = this.context
    const startedAt = now()
    let settled = false
    return (outcome, path) => {
      if (settled) {
        return
      }
      settled = true
      // A decision made after the host hung up never reached it, so it counts as abandoned.
      const recorded = socket.readyState === socket.OPEN ? outcome : 'abandoned'
      // Wall clock can step backwards; a negative latency would poison the percentiles it feeds.
      observer.recordHostPreAuth?.(path, recorded, Math.max(0, now() - startedAt))
    }
  }

  private refuse(
    { socket, settlePreAuth }: UnprovenControl,
    path: HostPreAuthPath,
    code: number,
    reason: string
  ): void {
    settlePreAuth('refused', path)
    this.context.observer.recordAuth(false)
    socket.close(code, reason)
  }

  private async receiveHello(control: UnprovenControl, candidate: unknown): Promise<void> {
    const { socket, identity } = control
    const { config, assignments, reserveAdmission } = this.context
    // Which check decided the hello; refusals before one answers stay 'beforeCheck'.
    let path: HostPreAuthPath = 'beforeCheck'
    const refuse = (code: number, reason: string): void => this.refuse(control, path, code, reason)
    const hello = HostHelloSchema.safeParse(candidate)
    const hostPublicKey = hello.success ? decodeHostPublicKey(hello.data) : null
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
      relayHostIdOf(hostPublicKey) !== identity.relayHostId
    ) {
      refuse(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'host key binding mismatch')
      return
    }
    const { assignmentEpoch } = hello.data
    const lease = {
      lease: control.assignmentLease,
      userId: identity.sub,
      relayHostId: identity.relayHostId,
      helloEpoch: assignmentEpoch
    }
    const leaseShadow = config.role === 'cell' ? this.assignmentLeaseShadow : undefined
    const leaseCheck = leaseShadow?.check(lease) ?? null
    // Reserve mode admits, in order, a booking, a seat this cell remembers, and (dark) a valid
    // lease; anything else falls to today's database check. The mode is read once per hello.
    const reserveMode = inReserveMode(this.context)
    let reservedBy: string | undefined
    let admittedFromMemory = false
    if (reserveMode) {
      const booking = reserveAdmission!.book.take(
        identity.sub,
        identity.relayHostId,
        assignmentEpoch
      )
      reservedBy = booking?.directorId
      admittedFromMemory =
        booking !== null ||
        this.reserveSeating.seatedHereAt(identity.sub, identity.relayHostId, assignmentEpoch) ||
        (reserveAdmission!.ticketEnforce() &&
          (await reserveAdmission!.verifyLease(lease)) === 'valid')
      if (admittedFromMemory) {
        path = 'reserve'
      }
    }
    if (reserveMode && !admittedFromMemory && reserveAdmission!.databaseShedding()) {
      // Memory cannot admit it (e.g. seated here, but at another epoch), and the wedged pool
      // would only time out its database check: shed it now, as the upgrade shed does.
      refuse(RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'relay temporarily unavailable')
      return
    }
    const assignmentReadStartedAt = performance.now()
    const assignmentValid =
      admittedFromMemory ||
      (await assignments.verifyCellAssignment({
        userId: identity.sub,
        relayHostId: identity.relayHostId,
        cellId: config.cellId,
        assignmentEpoch,
        allowUnassignedBootstrap: config.role === 'combined'
      }))
    // The database answer decides; the lease is only compared with it.
    if (leaseShadow && leaseCheck && !admittedFromMemory) {
      leaseShadow.record(leaseCheck, assignmentValid, performance.now() - assignmentReadStartedAt)
    }
    if (!admittedFromMemory) {
      path = 'db'
    }
    if (!assignmentValid) {
      refuse(RELAY_CLOSE_CODE.WRONG_CELL, 'wrong assignment epoch')
      return
    }
    if (socket.readyState !== socket.OPEN) {
      control.settlePreAuth('abandoned', path)
      return
    }
    this.challenge(control, hello.data, hostPublicKey, {
      path,
      reserved: admittedFromMemory ? { reservedBy } : undefined
    })
  }

  private challenge(
    control: UnprovenControl,
    hello: HostHello,
    hostPublicKey: Uint8Array,
    { path, reserved }: HelloAdmission
  ): void {
    const { socket, identity, settlePreAuth } = control
    const { config, observer, now } = this.context
    const key = hostSessionKey(identity.sub, identity.relayHostId)
    const existing = this.sessions.at(key)
    const rebind = Boolean(
      existing &&
        hello.controlResumeSecret &&
        hello.controlResumeSecret === existing.controlResumeSecret &&
        (existing.state === 'orphaned' || existing.state === 'active') &&
        sameHostIdentity(existing.identity, identity)
    )
    // Advance beyond remembered generations after map removal; delayed old socket leaves must never erase successor seats.
    const floor = this.sessions.generationFloor(key)
    const generation = rebind
      ? existing!.generation
      : Math.max(existing?.generation ?? 0, floor) + 1
    const challenge = createHostChallenge({
      relayOrigin: config.publicUrl,
      identity,
      hello,
      hostPublicKey,
      resumeRequested: rebind,
      now
    })
    sendFrame(socket, 'host-challenge', challenge.frame)
    readControlFrame(
      socket,
      HOST_CHALLENGE_TTL_MS,
      'host proof timeout',
      (raw, isBinary) => {
        if (!challenge.isProvenBy(raw, isBinary)) {
          this.refuse(control, path, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host proof')
          return
        }
        settlePreAuth('admitted', path)
        observer.recordAuth(true)
        guardSessionTask(
          () =>
            this.activations.activate({
              socket,
              identity,
              existing,
              generation,
              rebind,
              assignmentEpoch: hello.assignmentEpoch,
              appVersion: hello.appVersion,
              connectionInclusionWatermark: control.connectionInclusionWatermark,
              reserved
            }),
          socket,
          'host activation'
        )
      },
      preAuthEnded(settlePreAuth, path)
    )
  }
}

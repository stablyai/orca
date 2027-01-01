// Phones asking for the host: checks the credential and the host's seat, holds a connection for
// the host to attach to, and confirms it once the host's data socket has.
import nacl from 'tweetnacl'
import { RELAY_CLOSE_CODE } from '../../../../packages/relay-contract/src/close-codes'
import {
  MAX_EARLY_E2EE_HEADER_BYTES,
  RELAY_HOST_CAPABILITY_EARLY_E2EE_HELLO
} from '../../../../packages/relay-contract/src/control-messages'
import type { RelayHello } from '../../../../packages/relay-contract/src/credential-messages'
import { RELAY_PROTOCOL_LIMITS } from '../../../../packages/relay-contract/src/protocol-limits'
import { b64url } from '../bytes'
import { INVITE_BUSY, type CredentialReservation } from '../edge-backend'
import { edgeConfig, type Env } from '../env'
import { metric } from '../metrics'
import { parseConnId } from '../splice-slot'
import type { Control } from './control-attachment'
import { authActive } from './control-authorization'
import type { ControlLiveness } from './control-liveness'
import type { ControlSockets } from './control-sockets'
import type { Conns, HostConnections } from './host-connections'
import type { HostDatabase } from './host-database'
import { rememberedCloseReason, type HostSession } from './host-session'
import type { ObjectAlarm } from './object-alarm'
import type { PhoneSlots } from './phone-slots'

export type AuthorizeResult =
  | {
      ok: true
      connTicket: string
      generation: number
      e2eeHelloSent?: boolean
      hostPlace?: string
    }
  | { ok: false; code: number; reason?: string }
export type ConfirmResult = { ok: true; hello: RelayHello } | { ok: false; code: number }

const GENERIC_REJECT_REASON = 'relay connection rejected'

type AdmissionNeeds = {
  sockets: Pick<ControlSockets, 'active' | 'attachment' | 'keepalive'>
  liveness: Pick<ControlLiveness, 'probeSilent'>
  database: Pick<HostDatabase, 'backend'>
  session: Pick<HostSession, 'read'>
  connections: Pick<HostConnections, 'read' | 'save'>
  slots: Pick<PhoneSlots, 'settlePick' | 'pruneDead' | 'reclaimOwn' | 'recordFull'>
  alarm: Pick<ObjectAlarm, 'reschedule'>
}

const hostFull = (conns: Conns) =>
  Object.keys(conns).length >= RELAY_PROTOCOL_LIMITS.maxConnectionsPerHost

export class PhoneAdmission {
  constructor(
    private readonly env: Env,
    private readonly needs: AdmissionNeeds
  ) {}

  // Same order and answers as a cell (host-session-registry acceptClient): one device read for a
  // resume token, else the invite/reservation path; a refused token is 4401; a valid invite between
  // tries is 4429; a missing seat is 4409 when the assignment names another cell, else 4404; a full
  // host is 4429. Database failures answer 4503, never 4401.
  async authorize(
    connId: string,
    credentialToken: string,
    e2eeHello?: string
  ): Promise<AuthorizeResult> {
    const { sockets, liveness, database, connections, slots, alarm } = this.needs
    const hostId = parseConnId(connId)?.relayHostId
    if (!hostId) {
      return { ok: false, code: RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL }
    }
    let reservation: CredentialReservation | typeof INVITE_BUSY | null
    try {
      const found = await database.backend.lookupResume(hostId, credentialToken)
      if (found.outcome === 'refused') {
        return { ok: false, code: RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL }
      }
      reservation =
        found.outcome === 'resume'
          ? found.reservation
          : await database.backend.reserveCredential(hostId, credentialToken)
    } catch {
      return { ok: false, code: RELAY_CLOSE_CODE.DRAINING }
    }
    if (!reservation) {
      return { ok: false, code: RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL }
    }
    if (reservation === INVITE_BUSY) {
      return { ok: false, code: RELAY_CLOSE_CODE.LIMIT_EXCEEDED }
    }
    // A keepalive host may have died unnoticed (no alarm watches an idle one): probe it first.
    await liveness.probeSilent()
    let control = sockets.active()
    if (!seats(control, reservation)) {
      return this.refuseUnseated(control, reservation)
    }
    let conns = await connections.read()
    if (hostFull(conns)) {
      let recordReclaimed = () => {}
      const details = await slots.pruneDead(Object.keys(conns))
      conns = await connections.read()
      if (hostFull(conns)) {
        const full = conns
        // Re-read after it: another phone may have taken the freed slot meanwhile.
        if (await slots.reclaimOwn(reservation, conns, details)) {
          conns = await connections.read()
        }
        const { place } = control.a
        if (hostFull(conns)) {
          slots.recordFull('refused', reservation, full, details, place)
          await database.backend.failReservation(reservation).catch(() => {})
          return { ok: false, code: RELAY_CLOSE_CODE.LIMIT_EXCEEDED }
        }
        recordReclaimed = () => slots.recordFull('reclaimed', reservation, full, details, place)
      }
      // The control may have closed, rebound or been replaced during the calls above.
      control = sockets.active()
      if (!seats(control, reservation)) {
        return this.refuseUnseated(control, reservation)
      }
      recordReclaimed()
    }
    slots.settlePick(connId)
    const connTicket = b64url(nacl.randomBytes(32))
    const generation = control.a.generation!
    conns[connId] = { phase: 'pending', generation, connTicket, reservation }
    await connections.save(conns)
    const e2eeHelloSent =
      typeof e2eeHello === 'string' &&
      e2eeHello.length > 0 &&
      e2eeHello.length <= MAX_EARLY_E2EE_HEADER_BYTES &&
      control.a.caps.includes(RELAY_HOST_CAPABILITY_EARLY_E2EE_HELLO)
    this.sendConnOpen(control.ws, {
      type: 'conn-open',
      connId,
      connTicket,
      kind: reservation.credentialKind,
      relayDeviceId: reservation.relayDeviceId,
      attachDeadlineMs: RELAY_PROTOCOL_LIMITS.hostAttachDeadlineMs,
      ...(e2eeHelloSent ? { e2eeHello } : {})
    })
    // The first phone of a keepalive host arms its silence check (reschedule).
    if (sockets.keepalive(control.a)) {
      await alarm.reschedule()
    }
    return {
      ok: true,
      connTicket,
      generation,
      ...(e2eeHelloSent ? { e2eeHelloSent: true } : {}),
      ...(edgeConfig(this.env).slotMetrics && control.a.place ? { hostPlace: control.a.place } : {})
    }
  }

  // Persists the connection basis (what device-resume-confirm and install read later), then
  // answers the phone's relay-hello.
  async confirm(
    connId: string,
    generation: number,
    e2eeHelloForwarded: boolean
  ): Promise<ConfirmResult> {
    const { sockets, database, connections } = this.needs
    const conns = await connections.read()
    const conn = conns[connId]
    if (!conn || conn.phase !== 'pending' || conn.generation !== generation) {
      return { ok: false, code: RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL }
    }
    if (sockets.active()?.a.generation !== generation) {
      return { ok: false, code: RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL }
    }
    const r = conn.reservation
    const deadline =
      r.credentialKind === 'resume'
        ? Date.now() + RELAY_PROTOCOL_LIMITS.resumeConfirmationDeadlineMs
        : r.leaseExpiresAt
    try {
      await database.backend.recordConnectionBasis({
        ...r,
        basisConnId: connId,
        owningControlGeneration: generation,
        deadline
      })
    } catch {
      delete conns[connId]
      await connections.save(conns)
      await database.backend.failReservation(r).catch(() => {})
      return { ok: false, code: RELAY_CLOSE_CODE.LIMIT_EXCEEDED }
    }
    conns[connId] = { ...conn, phase: 'active', connTicket: undefined }
    await connections.save(conns)
    return { ok: true, hello: relayHello(r, e2eeHelloForwarded) }
  }

  private async refuseUnseated(
    control: Control | null,
    reservation: CredentialReservation
  ): Promise<AuthorizeResult> {
    const why =
      !control || control.a.generation === undefined
        ? 'no_control'
        : !authActive(control.a)
          ? 'auth_expired'
          : 'user_mismatch'
    metric(this.env, 'phone_unseated', 1, why, [], '', control?.a.place)
    await this.needs.database.backend.failReservation(reservation).catch(() => {})
    return this.missedSeat(reservation)
  }

  private async missedSeat(reservation: CredentialReservation): Promise<AuthorizeResult> {
    let elsewhere: boolean
    try {
      elsewhere = await this.needs.database.backend.assignedElsewhere(
        reservation.userId,
        reservation.relayHostId
      )
    } catch {
      // As the cells: an unreadable row sends the phone to its director rather than pinning it.
      elsewhere = true
    }
    if (elsewhere) {
      return { ok: false, code: RELAY_CLOSE_CODE.WRONG_CELL }
    }
    const session = await this.needs.session.read()
    return {
      ok: false,
      code: RELAY_CLOSE_CODE.HOST_OFFLINE,
      reason: rememberedCloseReason(session) ?? GENERIC_REJECT_REASON
    }
  }

  // A conn-open the seat cannot take (its socket is closing) is otherwise silent until the phone's attach deadline.
  private sendConnOpen(ws: WebSocket, payload: Record<string, unknown>): void {
    try {
      ws.send(JSON.stringify(payload))
    } catch (error) {
      metric(
        this.env,
        'conn_open_send_failed',
        1,
        error instanceof Error ? error.name : 'unknown',
        [],
        '',
        this.needs.sockets.attachment(ws)?.place
      )
    }
  }
}

function seats(control: Control | null, reservation: CredentialReservation): control is Control {
  return (
    control !== null &&
    control.a.generation !== undefined &&
    authActive(control.a) &&
    // The spike backend has no user binding; the database path must match the seated user.
    (reservation.userId === '' || reservation.userId === control.a.claims.userId)
  )
}

function relayHello(r: CredentialReservation, e2eeHelloForwarded: boolean): RelayHello {
  const forwarded = e2eeHelloForwarded ? { e2eeHelloForwarded: true as const } : {}
  if (r.credentialKind !== 'resume') {
    return { ok: true, credentialKind: 'invite', leaseExpiresAt: r.leaseExpiresAt, ...forwarded }
  }
  return {
    ok: true,
    credentialKind: 'resume',
    leaseExpiresAt: r.leaseExpiresAt,
    acceptedCredentialVersion: r.acceptedCredentialVersion!,
    acceptedAs: r.acceptedAs!,
    resumeExpiresAt: r.resumeExpiresAt!,
    ...(r.graceExpiresAt === undefined ? {} : { graceExpiresAt: r.graceExpiresAt }),
    ...forwarded
  }
}

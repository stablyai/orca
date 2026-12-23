// HostRelay RPCs for phones: slot allocation from the Worker, and phone authorization, splice
// confirmation and close from the SpliceRelay objects.
import nacl from 'tweetnacl'
import {
  MAX_EARLY_E2EE_HEADER_BYTES,
  RELAY_HOST_CAPABILITY_EARLY_E2EE_HELLO
} from '../../../packages/relay-contract/src/control-messages'
import type { RelayHello } from '../../../packages/relay-contract/src/credential-messages'
import { RELAY_CLOSE_CODE } from '../../../packages/relay-contract/src/close-codes'
import { RELAY_PROTOCOL_LIMITS } from '../../../packages/relay-contract/src/protocol-limits'
import { SPLICE_SLOTS, makeConnId, parseConnId } from './splice-slot'
import { INVITE_BUSY, type CredentialReservation } from './edge-backend'
import { b64url } from './bytes'
import { metric } from './metrics'
import { reclaimable, slotCensus, type SlotDetail } from './slot-census'
import { HostRelayControl } from './host-relay-control'
import { GENERIC_REJECT_REASON, type Conn, type ControlAttachment, type AuthorizeResult, type ConfirmResult } from './host-relay-base'

type Seat = { ws: WebSocket; a: ControlAttachment }

const hostFull = (conns: Record<string, Conn>) => Object.keys(conns).length >= RELAY_PROTOCOL_LIMITS.maxConnectionsPerHost

export abstract class HostRelayPhones extends HostRelayControl {
  // ---------------- RPC from the Worker ----------------

  // Picks the least-busy slot of this host's splice pool for a new phone connection, so concurrent
  // phones land in different objects. Ties go to a random slot. Not a reservation: a slot can still
  // hold several splices, and the 8-connection budget is enforced in authorizePhone.
  // Object backend: null for a host the director has not pushed (never, or wiped since), so the
  // Worker answers the phone without this object or a splice object writing any storage.
  async allocateConnId(relayHostId: string): Promise<string | null> {
    if (this.config.backend === 'object' && !this.pushed()) { return null }
    const now = Date.now()
    this.recentPicks = this.recentPicks.filter((p) => now - p.at < 15_000)
    const load = new Array<number>(SPLICE_SLOTS).fill(0)
    for (const connId of Object.keys(await this.conns())) {
      const parsed = parseConnId(connId)
      if (parsed) { load[parsed.slot]++ }
    }
    for (const p of this.recentPicks) { load[p.slot]++ }
    const min = Math.min(...load)
    const candidates = load.flatMap((n, slot) => (n === min ? [slot] : []))
    const slot = candidates[Math.floor(Math.random() * candidates.length)]
    this.recentPicks.push({ slot, at: now })
    return makeConnId(relayHostId, slot)
  }

  // Read-only: an object nobody pushed has no tables, and this must not create them.
  protected pushed(): boolean {
    if (this.pushedCache !== null) { return this.pushedCache }
    const sql = this.ctx.storage.sql
    if (sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'edge_assignment'").toArray().length === 0) {
      this.pushedCache = false
      return false
    }
    this.pushedCache = sql.exec('SELECT 1 FROM edge_assignment WHERE id = 1').toArray().length > 0
    return this.pushedCache
  }

  // ---------------- RPC from SpliceRelay ----------------

  // Phone presented relay-auth to its splice object. Same order and answers as a cell
  // (host-session-registry acceptClient): one device read for a resume token, else the invite/
  // reservation path; a refused token is 4401; a valid invite between tries is 4429; a missing seat is
  // 4409 when the assignment names another cell, else 4404; a full host is 4429. Database failures
  // answer 4503, never 4401.
  async authorizePhone(connId: string, credentialToken: string, e2eeHello?: string): Promise<AuthorizeResult> {
    const hostId = parseConnId(connId)?.relayHostId
    if (!hostId) { return { ok: false, code: RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL } }
    let reservation: CredentialReservation | typeof INVITE_BUSY | null
    try {
      const found = await this.backend.lookupResume(hostId, credentialToken)
      if (found.outcome === 'refused') { return { ok: false, code: RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL } }
      reservation =
        found.outcome === 'resume' ? found.reservation : await this.backend.reserveCredential(hostId, credentialToken)
    } catch {
      return { ok: false, code: RELAY_CLOSE_CODE.DRAINING }
    }
    if (!reservation) { return { ok: false, code: RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL } }
    if (reservation === INVITE_BUSY) { return { ok: false, code: RELAY_CLOSE_CODE.LIMIT_EXCEEDED } }
    // A keepalive host may have died unnoticed (no alarm watches an idle one): probe it first.
    await this.probeSilentControls()
    let control = this.activeControl()
    if (!this.seats(control, reservation)) { return this.refuseUnseated(control, reservation) }
    let conns = await this.conns()
    if (hostFull(conns)) {
      let recordReclaimed = () => {}
      const slots = await this.pruneDeadConns(Object.keys(conns))
      conns = await this.conns()
      if (hostFull(conns)) {
        const full = conns
        // Re-read after it: another phone may have taken the freed slot meanwhile.
        if (await this.reclaimOwnSlot(reservation, conns, slots)) { conns = await this.conns() }
        const { place } = control.a
        if (hostFull(conns)) {
          this.slotsFullMetric('refused', reservation, full, slots, place)
          await this.backend.failReservation(reservation).catch(() => {})
          return { ok: false, code: RELAY_CLOSE_CODE.LIMIT_EXCEEDED }
        }
        recordReclaimed = () => this.slotsFullMetric('reclaimed', reservation, full, slots, place)
      }
      // The control may have closed, rebound or been replaced during the calls above.
      control = this.activeControl()
      if (!this.seats(control, reservation)) { return this.refuseUnseated(control, reservation) }
      recordReclaimed()
    }
    const picked = parseConnId(connId)
    const pickIndex = this.recentPicks.findIndex((p) => p.slot === picked?.slot)
    if (pickIndex !== -1) { this.recentPicks.splice(pickIndex, 1) }
    const connTicket = b64url(nacl.randomBytes(32))
    const generation = control.a.generation!
    conns[connId] = { phase: 'pending', generation, connTicket, reservation }
    await this.saveConns(conns)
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
    if (this.keepalive(control.a)) { await this.reschedule() }
    return {
      ok: true,
      connTicket,
      generation,
      ...(e2eeHelloSent ? { e2eeHelloSent: true } : {}),
      ...(this.config.slotMetrics && control.a.place ? { hostPlace: control.a.place } : {})
    }
  }

  private seats(control: Seat | null, reservation: CredentialReservation): control is Seat {
    return (
      control !== null &&
      control.a.generation !== undefined &&
      this.authActive(control.a) &&
      // The spike backend has no user binding; the database path must match the seated user.
      (reservation.userId === '' || reservation.userId === control.a.claims.userId)
    )
  }

  private async refuseUnseated(control: Seat | null, reservation: CredentialReservation): Promise<AuthorizeResult> {
    const why = !control || control.a.generation === undefined ? 'no_control' : !this.authActive(control.a) ? 'auth_expired' : 'user_mismatch'
    metric(this.env, 'phone_unseated', 1, why, [], '', control?.a.place)
    await this.backend.failReservation(reservation).catch(() => {})
    return this.missedSeat(reservation)
  }

  // A conn-open the seat cannot take (its socket is closing) is otherwise silent until the phone's attach deadline.
  private sendConnOpen(ws: WebSocket, payload: Record<string, unknown>): void {
    try {
      ws.send(JSON.stringify(payload))
    } catch (error) {
      metric(this.env, 'conn_open_send_failed', 1, error instanceof Error ? error.name : 'unknown', [], '', this.attachment(ws)?.place)
    }
  }

  protected async missedSeat(reservation: CredentialReservation): Promise<AuthorizeResult> {
    let elsewhere: boolean
    try {
      elsewhere = await this.backend.assignedElsewhere(reservation.userId, reservation.relayHostId)
    } catch {
      // As the cells: an unreadable row sends the phone to its director rather than pinning it.
      elsewhere = true
    }
    if (elsewhere) { return { ok: false, code: RELAY_CLOSE_CODE.WRONG_CELL } }
    const session = await this.readSession()
    const remembered =
      session?.closeReason && session.closeReason.expiresAt > Date.now() ? session.closeReason.reason : undefined
    return { ok: false, code: RELAY_CLOSE_CODE.HOST_OFFLINE, reason: remembered ?? GENERIC_REJECT_REASON }
  }

  // Host data socket presented a valid ticket to the splice object. Persists the connection basis
  // (what device-resume-confirm and install read later), then answers the phone's relay-hello.
  async confirmSplice(connId: string, generation: number, e2eeHelloForwarded = false): Promise<ConfirmResult> {
    const conns = await this.conns()
    const conn = conns[connId]
    if (!conn || conn.phase !== 'pending' || conn.generation !== generation) {
      return { ok: false, code: RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL }
    }
    if (this.activeControl()?.a.generation !== generation) {
      return { ok: false, code: RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL }
    }
    const r = conn.reservation
    const deadline =
      r.credentialKind === 'resume' ? Date.now() + RELAY_PROTOCOL_LIMITS.resumeConfirmationDeadlineMs : r.leaseExpiresAt
    try {
      await this.backend.recordConnectionBasis({ ...r, basisConnId: connId, owningControlGeneration: generation, deadline })
    } catch {
      delete conns[connId]
      await this.saveConns(conns)
      await this.backend.failReservation(r).catch(() => {})
      return { ok: false, code: RELAY_CLOSE_CODE.LIMIT_EXCEEDED }
    }
    conns[connId] = { ...conn, phase: 'active', connTicket: undefined }
    await this.saveConns(conns)
    const hello: RelayHello =
      r.credentialKind === 'resume'
        ? {
            ok: true,
            credentialKind: 'resume',
            leaseExpiresAt: r.leaseExpiresAt,
            acceptedCredentialVersion: r.acceptedCredentialVersion!,
            acceptedAs: r.acceptedAs!,
            resumeExpiresAt: r.resumeExpiresAt!,
            ...(r.graceExpiresAt === undefined ? {} : { graceExpiresAt: r.graceExpiresAt }),
            ...(e2eeHelloForwarded ? { e2eeHelloForwarded: true } : {})
          }
        : {
            ok: true,
            credentialKind: 'invite',
            leaseExpiresAt: r.leaseExpiresAt,
            ...(e2eeHelloForwarded ? { e2eeHelloForwarded: true } : {})
          }
    return { ok: true, hello }
  }

  async spliceClosed(connId: string): Promise<void> {
    const conns = await this.conns()
    const conn = conns[connId]
    if (!conn) { return }
    delete conns[connId]
    await this.saveConns(conns)
    await this.releaseConn(connId, conn)
  }

  // A splice object that was reset never reports its close. Ask before refusing on the budget.
  // The same call brings back what each live slot is doing; a splice object on an older version
  // ignores the argument and answers only true.
  // A failed call says nothing about the splice, so its entry stays; one still failing at a check a
  // silence timeout or more after the first goes, so a broken object cannot hold a slot for good.
  protected async pruneDeadConns(ids: string[]): Promise<Map<string, SlotDetail>> {
    const detail = this.config.slotMetrics || this.config.slotReclaimSilentMs > 0
    const alive = await Promise.all(ids.map((id) => this.splice(id).isAlive(id, detail).catch(() => null)))
    // Other phones came and went during the calls: change only these entries in what is stored now.
    const conns = await this.conns()
    const now = Date.now()
    const dead: [string, Conn][] = []
    let changed = false
    ids.forEach((id, i) => {
      const conn = conns[id]
      if (!conn) { return }
      const failing = alive[i] === null
      if (alive[i] || (failing && now - (conn.unansweredSince ?? now) < this.config.silenceTimeoutMs)) {
        if (failing === (conn.unansweredSince !== undefined)) { return }
        conns[id] = { ...conn, unansweredSince: failing ? now : undefined }
      } else {
        dead.push([id, conn])
        delete conns[id]
      }
      changed = true
    })
    if (changed) { await this.saveConns(conns) }
    await Promise.all(dead.map(([id, conn]) => this.releaseConn(id, conn)))
    return new Map(ids.flatMap((id, i) => {
      const answer = alive[i]
      return typeof answer === 'object' && answer !== null ? [[id, answer] as const] : []
    }))
  }

  // Off by default. Closes the dialing device's own most silent splice, never another device's. The
  // splice object judges the silence again as it closes, so a phone that just spoke keeps its slot;
  // one on an older version lacks the method and the phone is refused as before. A lost answer may
  // hide a close that happened: stop there rather than close a second one. The phone is refused once,
  // and its next dial finds the closed splice dead and takes the slot.
  private async reclaimOwnSlot(
    reservation: CredentialReservation,
    conns: Record<string, Conn>,
    slots: Map<string, SlotDetail>
  ): Promise<boolean> {
    const silentForMs = this.config.slotReclaimSilentMs
    if (silentForMs === 0) { return false }
    for (const id of reclaimable(reservation, conns, slots, silentForMs)) {
      const closed = await this.splice(id).closeIfSilent(id, silentForMs).catch(() => null)
      if (closed === null) { return false }
      if (closed) {
        await this.spliceClosed(id)
        return true
      }
    }
    return false
  }

  private slotsFullMetric(
    outcome: 'refused' | 'reclaimed',
    reservation: CredentialReservation,
    conns: Record<string, Conn>,
    slots: Map<string, SlotDetail>,
    place: string | undefined
  ): void {
    if (!this.config.slotMetrics) { return }
    try {
      const { devices, extra } = slotCensus(reservation, conns, slots, this.config.slotReclaimSilentMs || this.config.silenceTimeoutMs)
      metric(this.env, 'slots_full', devices, outcome, extra, reservation.credentialKind, place)
    } catch {
      // Counting must never decide a phone's admission.
    }
  }
}

// The control handshake: host-hello (key binding, assignment check, challenge), rebind
// eligibility, and the proof that seats a control (generation, resume secret, pending conns).
import nacl from 'tweetnacl'
import { RELAY_CLOSE_CODE } from '../../../../packages/relay-contract/src/close-codes'
import {
  HostChallengeAckSchema,
  HostHelloSchema,
  RELAY_HOST_CAPABILITY_CLIENT_KEEPALIVE,
  RELAY_HOST_CAPABILITY_PENDING_CONN_DETAILS
} from '../../../../packages/relay-contract/src/control-messages'
import {
  buildHostChallengePlaintext,
  buildHostProofMacInput,
  buildHostProofTranscript
} from '../../../../packages/relay-contract/src/host-proof-transcript'
import { b64, b64url, fromB64, hmacSha256, sha256B64url, timingSafeEqualStr } from '../bytes'
import { edgeConfig, type EdgeClaims, type Env } from '../env'
import { metric } from '../metrics'
import { INVALID_HOST_PROOF } from './challenge-rejection'
import { NO_DEADLINE, type ControlAttachment } from './control-attachment'
import type { ControlSockets } from './control-sockets'
import type { Conns, HostConnections } from './host-connections'
import type { HostDatabase } from './host-database'
import type { HostOwnership } from './host-ownership'
import type { HostSession } from './host-session'
import type { ObjectAlarm } from './object-alarm'

// Longer than one database operation can take (connect 2 s + query 5 s, edge-database.ts).
const ASSIGNMENT_CHECK_DEADLINE_MS = 8_000
// 6 h ± 30 min, as the cells: desktops re-ask the director at least this often.
const LEASE_BASE_MS = 6 * 60 * 60 * 1000
const LEASE_JITTER_MS = 30 * 60 * 1000

type HandshakeNeeds = {
  sockets: Pick<
    ControlSockets,
    'attachment' | 'attach' | 'send' | 'close' | 'retire' | 'active' | 'otherActive'
  >
  database: Pick<HostDatabase, 'backend'>
  ownership: Pick<HostOwnership, 'admits' | 'settle'>
  session: Pick<
    HostSession,
    'read' | 'save' | 'withinOrphanGrace' | 'lastControlClose' | 'forgetControlClose'
  >
  connections: Pick<HostConnections, 'read' | 'closeAllSplices'>
  alarm: Pick<ObjectAlarm, 'reschedule'>
}

type ProvenHello = {
  assignmentEpoch: number
  previousGeneration?: number
  controlResumeSecret?: string
}
// `heldBefore`: a session was stored; `replaced`: another control was still seated.
type Seat = {
  generation: number
  resumeSecret: string
  rebind: boolean
  heldBefore: boolean
  replaced: boolean
}

export class ControlHandshake {
  constructor(
    private readonly env: Env,
    private readonly needs: HandshakeNeeds
  ) {}

  async onHello(
    ws: WebSocket,
    a: ControlAttachment,
    type: unknown,
    body: Record<string, unknown>
  ): Promise<void> {
    const { sockets } = this.needs
    const hello = HostHelloSchema.safeParse(body)
    if (type !== 'host-hello' || !hello.success) {
      sockets.close(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host hello')
      return
    }
    const hostPublicKey = fromB64(hello.data.hostPublicKeyB64)
    const keyHostId = (await sha256B64url(hostPublicKey)).slice(0, 16)
    if (hello.data.relayHostId !== a.claims.relayHostId || keyHostId !== a.claims.relayHostId) {
      sockets.close(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'host key binding mismatch')
      return
    }
    // The first frame arrived in time: from here a slow check is the relay's problem (4429).
    a.phase = 'checking'
    a.deadline = Date.now() + ASSIGNMENT_CHECK_DEADLINE_MS
    sockets.attach(ws, a)
    try {
      await this.challenge(ws, a, hello.data, hostPublicKey)
    } catch (error) {
      // Transient: 4429 now, rather than a challenge the desktop waits out its connect deadline for.
      this.fail(ws, 'checking', error)
    }
  }

  async onProof(
    ws: WebSocket,
    a: ControlAttachment,
    type: unknown,
    body: Record<string, unknown>
  ): Promise<void> {
    const { sockets, ownership, session, connections, alarm } = this.needs
    const ack = HostChallengeAckSchema.safeParse(body)
    if (
      type !== 'host-challenge-ack' ||
      !ack.success ||
      ack.data.challengeId !== a.challengeId ||
      Date.now() > a.deadline ||
      !timingSafeEqualStr(ack.data.proofB64, a.expectedProof ?? '')
    ) {
      sockets.close(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, INVALID_HOST_PROOF)
      return
    }
    const now = Date.now()
    let seat: Seat
    let conns: Conns
    try {
      // The proof is what makes a claiming account the host's owner; no seat without ownership.
      const { userId, relayHostId } = a.claims
      if (!(await ownership.settle(userId, relayHostId, a.hello?.assignmentEpoch))) {
        sockets.close(ws, RELAY_CLOSE_CODE.WRONG_CELL, 'wrong assignment epoch')
        return
      }
      seat = await this.takeSeat(ws, a)
      conns = await connections.read()
    } catch (error) {
      // Proven but not seated (storage or a splice RPC failed) is transient: 4429 now, never 4401 later.
      this.fail(ws, 'proof', error)
      await this.orphanUnseatedSession().catch(() => {})
      return
    }
    const { generation, rebind } = seat
    this.activate(ws, a, generation, now)
    // A concurrent proof that failed may have orphaned the session while this one was seating.
    const stored = await session.read().catch(() => undefined)
    if (stored?.generation === generation && stored.orphanedAt !== null) {
      await session.save({ ...stored, orphanedAt: null }).catch(() => {})
    }
    this.acknowledge(ws, a, seat, conns)
    const keepalive = a.clientKeepalive ? 'keepalive' : 'legacy'
    metric(
      this.env,
      'control_active',
      1,
      rebind ? 'rebind' : 'new',
      [a.openedAt === undefined ? -1 : now - a.openedAt],
      keepalive,
      a.place
    )
    const last = await session.lastControlClose()
    if (last) {
      await session.forgetControlClose()
      metric(
        this.env,
        'reconnect_gap',
        Math.round((now - last.goneAt) / 1000),
        String(last.code),
        [Math.round((last.closedAt - last.goneAt) / 1000)],
        keepalive,
        a.place
      )
    } else if (seat.heldBefore && !seat.replaced) {
      metric(this.env, 'control_lost', 1, rebind ? 'rebind' : 'new', [], keepalive, a.place)
    }
    await alarm.reschedule()
  }

  // The alarm found a handshake past its phase's deadline.
  closeOverdue(ws: WebSocket, a: ControlAttachment): void {
    const { sockets } = this.needs
    if (a.phase === 'checking') {
      sockets.close(ws, RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'relay temporarily unavailable')
    } else {
      sockets.close(
        ws,
        RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL,
        a.phase === 'proof' ? 'host proof timeout' : 'first frame timeout'
      )
    }
  }

  private async challenge(
    ws: WebSocket,
    a: ControlAttachment,
    hello: ProvenHello,
    hostPublicKey: Uint8Array
  ): Promise<void> {
    const { sockets, database, ownership, alarm } = this.needs
    // The director's assignment row must place this host on the edge at the epoch the desktop was
    // given, as a cell checks its own id. A database failure is transient (4429), never a 4409.
    let assignmentValid: boolean
    try {
      const { userId, relayHostId } = a.claims
      assignmentValid =
        (await database.backend.verifyAssignment(userId, relayHostId, hello.assignmentEpoch)) ||
        (await ownership.admits(userId, hello.assignmentEpoch))
    } catch {
      sockets.close(ws, RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'relay temporarily unavailable')
      return
    }
    if (!assignmentValid) {
      sockets.close(ws, RELAY_CLOSE_CODE.WRONG_CELL, 'wrong assignment epoch')
      return
    }
    const current = sockets.attachment(ws)
    if (!current || current.k !== 'control' || current.phase !== 'checking') {
      return
    }
    const rebind = await this.canRebind(
      ws,
      current.claims,
      hello.previousGeneration,
      hello.controlResumeSecret
    )
    const issuedAt = Date.now()
    const expiresAt = issuedAt + 10_000
    const ephemeral = nacl.box.keyPair()
    const nonce = nacl.randomBytes(24)
    const challengeId = crypto.randomUUID()
    const secret = nacl.randomBytes(32)
    const transcript = buildHostProofTranscript({
      relayOrigin: current.origin,
      relayEphemeralPublicKey: ephemeral.publicKey,
      challengeNonce: nonce,
      challengeId,
      issuedAt,
      expiresAt,
      userId: current.claims.userId,
      profileId: current.claims.profileId,
      organizationId: current.claims.organizationId,
      relayHostId: current.claims.relayHostId,
      hostPublicKey,
      assignmentEpoch: hello.assignmentEpoch,
      previousGeneration: hello.previousGeneration,
      resumeRequested: rebind
    })
    const ciphertext = nacl.box(
      buildHostChallengePlaintext(transcript, secret),
      nonce,
      hostPublicKey,
      ephemeral.secretKey
    )
    current.phase = 'proof'
    current.deadline = expiresAt
    current.challengeId = challengeId
    current.expectedProof = b64(await hmacSha256(secret, buildHostProofMacInput(transcript)))
    current.hello = {
      assignmentEpoch: hello.assignmentEpoch,
      previousGeneration: hello.previousGeneration,
      controlResumeSecret: hello.controlResumeSecret
    }
    current.rebind = rebind
    sockets.attach(ws, current)
    sockets.send(ws, {
      type: 'host-challenge',
      challengeId,
      relayEphemeralPublicKeyB64: b64(ephemeral.publicKey),
      nonceB64: b64(nonce),
      ciphertextB64: b64(ciphertext),
      expiresAt
    })
    await alarm.reschedule()
  }

  // Rebind keeps the generation (and the host's splices): the secret matches, the stored session is
  // active or orphaned within its grace, and the identity is unchanged.
  private async canRebind(
    ws: WebSocket,
    claims: EdgeClaims,
    previousGeneration: number | undefined,
    secret: string | undefined
  ): Promise<boolean> {
    const { sockets, session } = this.needs
    if (secret === undefined) {
      return false
    }
    const stored = await session.read()
    if (!stored) {
      return false
    }
    const now = Date.now()
    return (
      (sockets.otherActive(ws).length > 0 ||
        session.withinOrphanGrace(stored, now, edgeConfig(this.env).orphanGraceMs)) &&
      stored.userId === claims.userId &&
      stored.profileId === claims.profileId &&
      stored.organizationId === claims.organizationId &&
      previousGeneration === stored.generation &&
      timingSafeEqualStr(
        await sha256B64url(new TextEncoder().encode(secret)),
        stored.resumeSecretHash
      )
    )
  }

  // Session first: a failed write must leave the control already serving phones seated.
  private async takeSeat(ws: WebSocket, a: ControlAttachment): Promise<Seat> {
    const { sockets, session, connections } = this.needs
    const stored = await session.read()
    const otherControls = sockets.otherActive(ws)
    // Re-check: the session may have moved on (another control, or the grace ran out) since hello.
    const rebind =
      a.rebind === true &&
      stored !== undefined &&
      (await this.canRebind(
        ws,
        a.claims,
        a.hello?.previousGeneration,
        a.hello?.controlResumeSecret
      ))
    const generation = rebind ? stored!.generation : (stored?.generation ?? 0) + 1
    const resumeSecret = rebind ? a.hello!.controlResumeSecret! : b64url(nacl.randomBytes(32))
    // A new control replaces whatever the last one said on its way out.
    await session.save({
      generation,
      resumeSecretHash: await sha256B64url(new TextEncoder().encode(resumeSecret)),
      userId: a.claims.userId,
      profileId: a.claims.profileId,
      organizationId: a.claims.organizationId,
      orphanedAt: null
    })
    const reason = rebind ? 'control rebound' : 'replaced by a newer generation'
    for (const old of otherControls) {
      sockets.retire(old, RELAY_CLOSE_CODE.PEER_DROPPED, reason)
    }
    if (!rebind) {
      await connections.closeAllSplices(RELAY_CLOSE_CODE.PEER_DROPPED, 'host control replaced')
    }
    return {
      generation,
      resumeSecret,
      rebind,
      heldBefore: stored !== undefined,
      replaced: otherControls.length > 0
    }
  }

  private activate(ws: WebSocket, a: ControlAttachment, generation: number, now: number): void {
    a.phase = 'active'
    a.activeAt = now
    a.generation = generation
    a.lastPongAt = now
    a.lastPingAt = now
    a.leaseExpiresAt = now + LEASE_BASE_MS + Math.round((Math.random() * 2 - 1) * LEASE_JITTER_MS)
    a.deadline = NO_DEADLINE
    a.clientKeepalive =
      edgeConfig(this.env).clientKeepalive &&
      a.caps.includes(RELAY_HOST_CAPABILITY_CLIENT_KEEPALIVE)
    delete a.expectedProof
    delete a.hello
    delete a.rebind
    this.needs.sockets.attach(ws, a)
  }

  private acknowledge(
    ws: WebSocket,
    a: ControlAttachment,
    { generation, resumeSecret }: Seat,
    conns: Conns
  ): void {
    const { sockets } = this.needs
    const details = a.caps.includes(RELAY_HOST_CAPABILITY_PENDING_CONN_DETAILS)
    const activeConnIds: string[] = []
    const pendingConns: Record<string, unknown>[] = []
    for (const [connId, c] of Object.entries(conns)) {
      if (c.phase === 'active') {
        activeConnIds.push(connId)
      }
      if (c.phase === 'pending' && c.connTicket && c.generation === generation) {
        pendingConns.push({
          connId,
          connTicket: c.connTicket,
          ...(details
            ? { kind: c.reservation.credentialKind, relayDeviceId: c.reservation.relayDeviceId }
            : {})
        })
      }
    }
    sockets.send(ws, {
      type: 'host-hello-ack',
      v: 1,
      generation,
      controlResumeSecret: resumeSecret,
      leaseExpiresAt: a.leaseExpiresAt,
      activeConnIds: activeConnIds.slice(0, 8),
      pendingConns: pendingConns.slice(0, 8)
    })
    // After the ack, which strict shipped parsers must see unchanged; only hosts that asked get it.
    if (a.clientKeepalive) {
      sockets.send(ws, {
        type: 'keepalive-offer',
        v: 1,
        intervalMs: edgeConfig(this.env).pingIntervalMs
      })
    }
  }

  // Only a socket still mid-handshake: an active or already-gone control is left alone.
  private fail(ws: WebSocket, phase: 'checking' | 'proof', error: unknown): void {
    const { sockets } = this.needs
    const current = sockets.attachment(ws)
    if (!current || current.k !== 'control' || current.phase === 'active') {
      return
    }
    metric(
      this.env,
      'control_handshake_error',
      1,
      phase,
      [],
      error instanceof Error ? error.name : 'unknown',
      current.place
    )
    sockets.close(ws, RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'relay temporarily unavailable')
  }

  // A seat saved but never activated (the incumbent already retired): start the orphan grace so
  // the alarm sweeps its splices, as for any lost control.
  private async orphanUnseatedSession(): Promise<void> {
    const { sockets, session, alarm } = this.needs
    const stored = await session.read().catch(() => undefined)
    if (!stored || stored.orphanedAt !== null || sockets.active()) {
      return
    }
    await session.save({ ...stored, orphanedAt: Date.now() })
    await alarm.reschedule()
  }
}

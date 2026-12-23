// HostRelay control handshake: host-hello (key binding, assignment check, challenge), rebind
// eligibility, and the proof that activates a control (generation, resume secret, pending conns).
import nacl from 'tweetnacl'
import { buildHostChallengePlaintext, buildHostProofMacInput, buildHostProofTranscript } from '../../../packages/relay-contract/src/host-proof-transcript'
import { HostChallengeAckSchema, HostHelloSchema, RELAY_HOST_CAPABILITY_CLIENT_KEEPALIVE, RELAY_HOST_CAPABILITY_PENDING_CONN_DETAILS } from '../../../packages/relay-contract/src/control-messages'
import { RELAY_CLOSE_CODE } from '../../../packages/relay-contract/src/close-codes'
import { metric } from './metrics'
import type { EdgeClaims } from './env'
import { b64, b64url, fromB64, hmacSha256, sha256B64url, timingSafeEqualStr } from './bytes'
import { HostRelayBase, ASSIGNMENT_CHECK_DEADLINE_MS, NO_DEADLINE, LEASE_BASE_MS, LEASE_JITTER_MS, type ControlAttachment, type Conn, type Session, LAST_CONTROL_CLOSE_KEY, type LastControlClose } from './host-relay-base'

// `heldBefore`: a session was stored; `replaced`: another control was still seated.
type SeatedControl = { generation: number; resumeSecret: string; rebind: boolean; heldBefore: boolean; replaced: boolean }

export abstract class HostRelayHandshake extends HostRelayBase {
  protected async onHostHello(ws: WebSocket, a: ControlAttachment, type: unknown, body: Record<string, unknown>): Promise<void> {
    const hello = HostHelloSchema.safeParse(body)
    if (type !== 'host-hello' || !hello.success) {
      this.close(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host hello')
      return
    }
    const hostPublicKey = fromB64(hello.data.hostPublicKeyB64)
    const keyHostId = (await sha256B64url(hostPublicKey)).slice(0, 16)
    if (hello.data.relayHostId !== a.claims.relayHostId || keyHostId !== a.claims.relayHostId) {
      this.close(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'host key binding mismatch')
      return
    }
    // The first frame arrived in time: from here a slow check is the relay's problem (4429).
    a.phase = 'checking'
    a.deadline = Date.now() + ASSIGNMENT_CHECK_DEADLINE_MS
    this.attach(ws, a)
    try {
      await this.challengeHost(ws, a, hello.data, hostPublicKey)
    } catch (error) {
      // Transient: 4429 now, rather than a challenge the desktop waits out its connect deadline for.
      this.failHandshake(ws, 'checking', error)
    }
  }

  private async challengeHost(
    ws: WebSocket,
    a: ControlAttachment,
    hello: { assignmentEpoch: number; previousGeneration?: number; controlResumeSecret?: string },
    hostPublicKey: Uint8Array
  ): Promise<void> {
    // The director's assignment row must place this host on the edge at the epoch the desktop was
    // given, as a cell checks its own id. A database failure is transient (4429), never a 4409.
    let assignmentValid: boolean
    try {
      assignmentValid = await this.backend.verifyAssignment(a.claims.userId, a.claims.relayHostId, hello.assignmentEpoch)
    } catch {
      this.close(ws, RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'relay temporarily unavailable')
      return
    }
    if (!assignmentValid) {
      this.close(ws, RELAY_CLOSE_CODE.WRONG_CELL, 'wrong assignment epoch')
      return
    }
    const current = this.attachment(ws)
    if (!current || current.k !== 'control' || current.phase !== 'checking') { return }
    const rebind = await this.canRebind(ws, current.claims, hello.previousGeneration, hello.controlResumeSecret)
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
    const ciphertext = nacl.box(buildHostChallengePlaintext(transcript, secret), nonce, hostPublicKey, ephemeral.secretKey)
    current.phase = 'proof'
    current.deadline = expiresAt
    current.challengeId = challengeId
    current.expectedProof = b64(await hmacSha256(secret, buildHostProofMacInput(transcript)))
    current.hello = {
      previousGeneration: hello.previousGeneration,
      controlResumeSecret: hello.controlResumeSecret
    }
    current.rebind = rebind
    this.attach(ws, current)
    this.send(ws, {
      type: 'host-challenge',
      challengeId,
      relayEphemeralPublicKeyB64: b64(ephemeral.publicKey),
      nonceB64: b64(nonce),
      ciphertextB64: b64(ciphertext),
      expiresAt
    })
    await this.reschedule()
  }

  // Rebind keeps the generation (and the host's splices): the secret matches, the stored session is
  // active or orphaned within its grace, and the identity is unchanged.
  protected async canRebind(
    ws: WebSocket,
    claims: EdgeClaims,
    previousGeneration: number | undefined,
    secret: string | undefined
  ): Promise<boolean> {
    if (secret === undefined) { return false }
    const stored = await this.readSession()
    if (!stored) { return false }
    const now = Date.now()
    const withinGrace =
      this.otherActiveControls(ws).length > 0 ||
      (stored.orphanedAt !== null && now - stored.orphanedAt <= this.config.orphanGraceMs) ||
      (stored.orphanedAt === null && now - this.bootAt <= this.config.orphanGraceMs)
    return (
      withinGrace &&
      stored.userId === claims.userId &&
      stored.profileId === claims.profileId &&
      stored.organizationId === claims.organizationId &&
      previousGeneration === stored.generation &&
      timingSafeEqualStr(await sha256B64url(new TextEncoder().encode(secret)), stored.resumeSecretHash)
    )
  }


  protected async onHostProof(ws: WebSocket, a: ControlAttachment, type: unknown, body: Record<string, unknown>): Promise<void> {
    const ack = HostChallengeAckSchema.safeParse(body)
    if (
      type !== 'host-challenge-ack' ||
      !ack.success ||
      ack.data.challengeId !== a.challengeId ||
      Date.now() > a.deadline ||
      !timingSafeEqualStr(ack.data.proofB64, a.expectedProof ?? '')
    ) {
      this.close(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host proof')
      return
    }
    const now = Date.now()
    let seated: SeatedControl
    let conns: Record<string, Conn>
    try {
      seated = await this.seatProvenControl(ws, a)
      conns = await this.conns()
    } catch (error) {
      // Proven but not seated (storage or a splice RPC failed) is transient: 4429 now, never 4401 later.
      this.failHandshake(ws, 'proof', error)
      await this.orphanUnseatedSession().catch(() => {})
      return
    }
    const { generation, resumeSecret, rebind, heldBefore, replaced } = seated
    const leaseExpiresAt = now + LEASE_BASE_MS + Math.round((Math.random() * 2 - 1) * LEASE_JITTER_MS)
    a.phase = 'active'
    a.activeAt = now
    a.generation = generation
    a.lastPongAt = now
    a.lastPingAt = now
    a.leaseExpiresAt = leaseExpiresAt
    a.deadline = NO_DEADLINE
    a.clientKeepalive = this.config.clientKeepalive && a.caps.includes(RELAY_HOST_CAPABILITY_CLIENT_KEEPALIVE)
    delete a.expectedProof
    delete a.hello
    delete a.rebind
    this.attach(ws, a)
    // A concurrent proof that failed may have orphaned the session while this one was seating.
    const session = await this.readSession().catch(() => undefined)
    if (session?.generation === generation && session.orphanedAt !== null) { await this.saveSession({ ...session, orphanedAt: null }).catch(() => {}) }
    const details = a.caps.includes(RELAY_HOST_CAPABILITY_PENDING_CONN_DETAILS)
    const activeConnIds: string[] = []
    const pendingConns: Record<string, unknown>[] = []
    for (const [connId, c] of Object.entries(conns)) {
      if (c.phase === 'active') { activeConnIds.push(connId) }
      if (c.phase === 'pending' && c.connTicket && c.generation === generation) {
        pendingConns.push({
          connId,
          connTicket: c.connTicket,
          ...(details ? { kind: c.reservation.credentialKind, relayDeviceId: c.reservation.relayDeviceId } : {})
        })
      }
    }
    this.send(ws, {
      type: 'host-hello-ack',
      v: 1,
      generation,
      controlResumeSecret: resumeSecret,
      leaseExpiresAt,
      activeConnIds: activeConnIds.slice(0, 8),
      pendingConns: pendingConns.slice(0, 8)
    })
    // After the ack, which strict shipped parsers must see unchanged; only hosts that asked get it.
    if (a.clientKeepalive) { this.send(ws, { type: 'keepalive-offer', v: 1, intervalMs: this.config.pingIntervalMs }) }
    metric(this.env, 'control_active', 1, rebind ? 'rebind' : 'new', [a.openedAt === undefined ? -1 : now - a.openedAt], a.clientKeepalive ? 'keepalive' : 'legacy', a.place)
    const last = await this.ctx.storage.get<LastControlClose>(LAST_CONTROL_CLOSE_KEY)
    if (last) {
      await this.ctx.storage.delete(LAST_CONTROL_CLOSE_KEY)
      metric(this.env, 'reconnect_gap', Math.round((now - last.goneAt) / 1000), String(last.code), [Math.round((last.closedAt - last.goneAt) / 1000)], a.clientKeepalive ? 'keepalive' : 'legacy', a.place)
    } else if (heldBefore && !replaced) {
      metric(this.env, 'control_lost', Math.round((now - this.bootAt) / 1000), rebind ? 'rebind' : 'new', [], a.clientKeepalive ? 'keepalive' : 'legacy', a.place)
    }
    await this.reschedule()
  }

  // Session first: a failed write must leave the control already serving phones seated.
  private async seatProvenControl(ws: WebSocket, a: ControlAttachment): Promise<SeatedControl> {
    const stored = await this.readSession()
    const otherControls = this.otherActiveControls(ws)
    // Re-check: the session may have moved on (another control, or the grace ran out) since hello.
    const rebind =
      a.rebind === true &&
      stored !== undefined &&
      (await this.canRebind(ws, a.claims, a.hello?.previousGeneration, a.hello?.controlResumeSecret))
    const generation = rebind ? stored!.generation : (stored?.generation ?? 0) + 1
    const resumeSecret = rebind ? a.hello!.controlResumeSecret! : b64url(nacl.randomBytes(32))
    // A new control replaces whatever the last one said on its way out.
    await this.saveSession({
      generation,
      resumeSecretHash: await sha256B64url(new TextEncoder().encode(resumeSecret)),
      userId: a.claims.userId,
      profileId: a.claims.profileId,
      organizationId: a.claims.organizationId,
      orphanedAt: null
    })
    const reason = rebind ? 'control rebound' : 'replaced by a newer generation'
    for (const old of otherControls) { this.retireControl(old, RELAY_CLOSE_CODE.PEER_DROPPED, reason) }
    if (!rebind) { await this.closeSplices(() => true, RELAY_CLOSE_CODE.PEER_DROPPED, 'host control replaced') }
    return { generation, resumeSecret, rebind, heldBefore: stored !== undefined, replaced: otherControls.length > 0 }
  }

  // Only a socket still mid-handshake: an active or already-gone control is left alone.
  protected failHandshake(ws: WebSocket, phase: 'checking' | 'proof', error: unknown): void {
    const current = this.attachment(ws)
    if (!current || current.k !== 'control' || current.phase === 'active') { return }
    metric(this.env, 'control_handshake_error', 1, phase, [], error instanceof Error ? error.name : 'unknown', current.place)
    this.close(ws, RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'relay temporarily unavailable')
  }

  // A seat saved but never activated (the incumbent already retired): start the orphan grace so
  // the alarm sweeps its splices, as for any lost control.
  private async orphanUnseatedSession(): Promise<void> {
    const session = await this.readSession().catch(() => undefined)
    if (!session || session.orphanedAt !== null || this.activeControl()) { return }
    await this.saveSession({ ...session, orphanedAt: Date.now() })
    await this.reschedule()
  }
}

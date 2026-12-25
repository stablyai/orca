// HostRelay's state and shared plumbing: socket attachments, the session, the host's connection
// bookkeeping (splice pool), alarm scheduling. The class chain is base → handshake → control →
// phones → director → HostRelay (host-relay.ts); each layer adds one group of handlers, nothing overrides.
import { DurableObject } from 'cloudflare:workers'
import type { RelayHello } from '../../../packages/relay-contract/src/credential-messages'
import { RELAY_CLOSE_CODE } from '../../../packages/relay-contract/src/close-codes'
import { CONTROL_CONTINUITY_LIMITS } from '../../../packages/relay-contract/src/control-continuity'
import { ASSIGNMENT_LIMITS } from '../../../packages/relay-contract/src/assignment-invariants'
import { relayHostCloseReasonFrom } from '../../../packages/relay-contract/src/host-close-reason'
import { RELAY_CLIENT_KEEPALIVE_ACK_FRAME, RELAY_CLIENT_KEEPALIVE_FRAME } from '../../../packages/relay-contract/src/control-messages'
import { parseConnId } from './splice-slot'
import { metric } from './metrics'
import { ObjectStore } from './object-store'
import { edgeConfig, type EdgeClaims, type EdgeConfig, type Env } from './env'
import { edgeBackend, type CredentialReservation, type EdgeBackend } from './edge-backend'
import { directorConfig } from './director-config'
import { USER_INDEX_PENDING_KEY, type UserIndexPending } from './user-index'
import { PERSISTED_JWKS_MAX_STALE_MS } from './jwks-persist'

// Longer than one database operation can take (connect 2 s + query 5 s, edge-database.ts).
export const ASSIGNMENT_CHECK_DEADLINE_MS = 8_000

export type ControlAttachment = {
  k: 'control'
  // 'checking': the hello arrived and the assignment check is in flight. Its deadline closes
  // 4429 (transient), never 4401, so a slow database cannot look like a bad credential.
  phase: 'hello' | 'checking' | 'proof' | 'active'
  claims: EdgeClaims
  origin: string
  caps: string[]
  deadline: number
  challengeId?: string
  expectedProof?: string
  hello?: { previousGeneration?: number; controlResumeSecret?: string }
  // Decided at hello, as the cells do: it is part of the proof transcript.
  rebind?: boolean
  generation?: number
  // Last inbound frame of any kind once active (named for pongs, which used to be the only signal).
  lastPongAt?: number
  lastPingAt?: number
  leaseExpiresAt?: number
  // Last auth-refresh that extended the token (absent on attachments from before this field).
  lastRefreshAt?: number
  // Last auth-refresh the relay could not judge for want of keys (no verdict on the token). Judged
  // refreshes clear it; it counts only while later than lastRefreshAt (keysUnjudged), so a mark
  // an older deploy left behind across an extension never qualifies.
  keysUnavailableAt?: number
  // The alarm's keys-outage hold past exp + grace: closed 4401 at `until`. Honoured only while
  // `exp` is still the control's claims.exp (authHold), so a hold an older deploy kept across an
  // extension can never close the control before its new expiry. `ended`: a verified refresh that
  // did not extend the token ended it; kept so the same exp is never held again.
  authHeld?: { exp: number; until: number; ended?: true }
  // Client ingress '<continent>/<colo>', for metrics.
  place?: string
  // The host took the keepalive offer: it sends the keepalive frame, which the runtime answers
  // without waking this object, so the alarm sends it no pings (keepalive() below).
  clientKeepalive?: boolean
  // A keepalive control found silent: one relay ping sent at this time (see probeSilentControls).
  probeAt?: number
  // Upgrade and activation times, for metrics (absent on attachments from before these fields).
  openedAt?: number
  activeAt?: number
}
export type Attachment = ControlAttachment
export type Conn = {
  phase: 'pending' | 'active'
  generation: number
  connTicket?: string
  reservation: CredentialReservation
  // At the cap its splice object failed to answer, and has not answered since (pruneDeadConns).
  unansweredSince?: number
}

export type Session = {
  generation: number
  resumeSecretHash: string
  userId: string
  profileId: string
  organizationId: string
  orphanedAt: number | null
  // The host's own close reason ('signed-out'), echoed on later phone 4404s, like the cells.
  closeReason?: { reason: string; expiresAt: number }
}

export type AuthorizeResult =
  | { ok: true; connTicket: string; generation: number; e2eeHelloSent?: boolean; hostPlace?: string }
  | { ok: false; code: number; reason?: string }
export type ConfirmResult = { ok: true; hello: RelayHello } | { ok: false; code: number }

export const NO_DEADLINE = Number.MAX_SAFE_INTEGER
const WEBSOCKET_OPEN = 1

// Sockets without a readyState (older test doubles) count as open.
export function socketOpen(ws: WebSocket): boolean {
  return typeof ws.readyState !== 'number' || ws.readyState === WEBSOCKET_OPEN
}
// How long a silent keepalive control has to answer the relay ping before it is closed.
export const KEEPALIVE_PROBE_MS = 10_000
// A control whose latest refresh failed only because no relay keys could be obtained (auth
// unreachable or refusing) is not closed 4401 at exp + grace: its credential was never judged,
// and closing every refreshing desktop at once turns an auth outage into a reconnect storm. The
// trade-off: during such an outage a held control can outlive its token by up to exp + 60 s +
// this. The mark only says "unjudged", and any connected client can produce it while keys are
// unavailable, so the hold is bounded three ways: anchored to the token's exp (retries never move
// it), under the control's 6 h lease, and with authActive false from exp, so it keeps only the
// existing control and splices (no new phone seats, invites or direct installs). 30 min is how
// long a stale key set is trusted in an outage (jwks-persist.ts).
export const KEYS_UNAVAILABLE_AUTH_GRACE_MS = PERSISTED_JWKS_MAX_STALE_MS
// Each hold ends up to this much earlier, at random, so controls held by one outage that outlasts
// the hold do not all close 4401 in the same instant.
export const KEYS_UNAVAILABLE_AUTH_JITTER_MS = 6 * 60 * 1000
export const SWEEP_AT_KEY = 'sweepAt'
// Diagnostics only: the host's last control close, read once by the next activation.
export const LAST_CONTROL_CLOSE_KEY = 'lastControlClose'
export type LastControlClose = { goneAt: number; closedAt: number; code: number }
// 6 h ± 30 min, as the cells: desktops re-ask the director at least this often.
export const LEASE_BASE_MS = 6 * 60 * 60 * 1000
export const LEASE_JITTER_MS = 30 * 60 * 1000
export const GENERIC_REJECT_REASON = 'relay connection rejected'

export abstract class HostRelayBase extends DurableObject<Env> {
  // A reset (code update past max_delay, runtime restart, eviction) drops sockets without close
  // events. A stored session with no live control is then treated as orphaned from this boot, so the
  // desktop can rebind within the grace and keep splices, which live in SpliceRelay objects.
  protected readonly bootAt = Date.now()
  // Slots handed out recently whose phone hasn't authorized yet (in memory; a hint only).
  protected recentPicks: { slot: number; at: number }[] = []
  protected backendCache: EdgeBackend | null = null
  // Hot-path in-memory caches avoid repeating DO storage reads across allocate/authorize/confirm/reschedule.
  protected connsCache: Record<string, Conn> | null = null
  protected sessionCache: Session | null | undefined = undefined
  protected sweepAtCache: number | null | undefined = undefined
  protected pushedCache: boolean | null = null

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    // Answered by the runtime while the object sleeps: no wake, no alarm, no duration.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(RELAY_CLIENT_KEEPALIVE_FRAME, RELAY_CLIENT_KEEPALIVE_ACK_FRAME))
  }

  protected get config(): EdgeConfig {
    return edgeConfig(this.env)
  }

  protected get backend(): EdgeBackend {
    this.backendCache ??= edgeBackend(this.env, this.config.backend === 'object' ? { database: this.store.database, assignments: this.store } : undefined)
    return this.backendCache
  }

  // Phase 2: this host's credential tables and pushed assignment, in the object's own SQLite.
  protected storeCache: ObjectStore | null = null
  protected get store(): ObjectStore {
    this.storeCache ??= new ObjectStore(
      this.ctx.storage.sql,
      (operation) => this.ctx.storage.transaction(() => operation()),
      this.config.cellId,
      (operation) => this.ctx.storage.transactionSync(operation)
    )
    return this.storeCache
  }

  // Active until the relay token expires; after that the seat only drains (cells: drain-only).
  protected authActive(a: ControlAttachment, now = Date.now()): boolean {
    return a.phase === 'active' && now <= a.claims.exp
  }

  // The keys-outage hold in force for the control's current token, if any.
  protected authHold(a: ControlAttachment): { exp: number; until: number } | undefined {
    return a.authHeld?.exp === a.claims.exp && !a.authHeld.ended ? a.authHeld : undefined
  }

  // The latest refresh went unjudged (no relay keys) and none has extended the token since.
  protected keysUnjudged(a: ControlAttachment): boolean {
    return a.keysUnavailableAt !== undefined && a.keysUnavailableAt > (a.lastRefreshAt ?? 0)
  }

  // When the alarm closes an active control 4401 for expired authorization: exp + grace, or the
  // end of the keys-outage hold the alarm granted it.
  protected authCloseAt(a: ControlAttachment): number {
    return this.authHold(a)?.until ?? a.claims.exp + CONTROL_CONTINUITY_LIMITS.expiredAuthExistingSpliceGraceMs
  }

  // Host-sent keepalive in use for this control (and not switched off since it was offered).
  protected keepalive(a: ControlAttachment): boolean {
    return a.clientKeepalive === true && this.config.clientKeepalive
  }

  // Last sign of life: any frame that woke the object, or a keepalive the runtime answered.
  protected lastSeen(ws: WebSocket, a: ControlAttachment): number {
    const answered = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0
    return Math.max(a.lastPongAt ?? 0, answered)
  }

  protected otherActiveControls(ws: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets('control').filter((s) => s !== ws && this.attachment(s)?.phase === 'active')
  }

  // A socket the relay already closed stays listed while the peer never answers the close (a
  // stalled path): skip it, and prefer the newest seat, so phones never go to a dead control.
  protected activeControl(): { ws: WebSocket; a: ControlAttachment } | null {
    let best: { ws: WebSocket; a: ControlAttachment } | null = null
    for (const ws of this.ctx.getWebSockets('control')) {
      const a = this.attachment(ws)
      if (a?.k !== 'control' || a.phase !== 'active' || !socketOpen(ws)) { continue }
      if (!best || (a.activeAt ?? 0) > (best.a.activeAt ?? 0)) { best = { ws, a } }
    }
    return best
  }

  // Closes a control that a newer one replaced, unseating it first: a close the peer never
  // answers must not leave it looking active.
  protected retireControl(ws: WebSocket, code: number, reason: string): void {
    const a = this.attachment(ws)
    if (a?.k === 'control' && a.phase === 'active') { metric(this.env, 'control_close', 1, String(code), [], '', a.place) }
    this.attach(ws, null)
    this.close(ws, code, reason)
  }

  // Best effort, as the cells: a pending phone's invite reservation goes back (cooldown), an
  // attached one's basis is deactivated; credential cleanup on the directors covers misses.
  protected async releaseConn(connId: string, conn: Conn): Promise<void> {
    const release =
      conn.phase === 'pending' ? this.backend.failReservation(conn.reservation) : this.backend.deactivateBasis(connId)
    await release.catch(() => {})
  }

  protected resetMemoryCaches(): void {
    this.storeCache = null
    this.backendCache = null
    this.connsCache = null
    this.sessionCache = undefined
    this.sweepAtCache = undefined
    this.pushedCache = null
  }

  protected async conns(): Promise<Record<string, Conn>> {
    if (this.connsCache === null) {
      this.connsCache = (await this.ctx.storage.get<Record<string, Conn>>('conns')) ?? {}
    }
    return { ...this.connsCache }
  }

  protected async saveConns(conns: Record<string, Conn>): Promise<void> {
    const snapshot = { ...conns }
    try {
      await this.ctx.storage.put('conns', snapshot)
      this.connsCache = snapshot
    } catch (error) {
      this.connsCache = null
      throw error
    }
  }

  protected async readSession(): Promise<Session | undefined> {
    if (this.sessionCache === undefined) {
      this.sessionCache = (await this.ctx.storage.get<Session>('session')) ?? null
    }
    return this.sessionCache ?? undefined
  }

  protected async saveSession(session: Session): Promise<void> {
    try {
      await this.ctx.storage.put<Session>('session', session)
      this.sessionCache = session
    } catch (error) {
      this.sessionCache = undefined
      throw error
    }
  }

  protected async readSweepAt(): Promise<number | undefined> {
    if (this.sweepAtCache === undefined) {
      this.sweepAtCache = (await this.ctx.storage.get<number>(SWEEP_AT_KEY)) ?? null
    }
    return this.sweepAtCache ?? undefined
  }

  protected async saveSweepAt(at: number): Promise<void> {
    try {
      await this.ctx.storage.put(SWEEP_AT_KEY, at)
      this.sweepAtCache = at
    } catch (error) {
      this.sweepAtCache = undefined
      throw error
    }
  }


  protected splice(connId: string) {
    const object = parseConnId(connId)?.object ?? connId
    return this.env.SPLICE_RELAY.get(this.env.SPLICE_RELAY.idFromName(object))
  }

  protected async closeSplices(filter: (c: Conn) => boolean, code: number, reason: string): Promise<void> {
    const conns = await this.conns()
    const ids = Object.keys(conns).filter((id) => filter(conns[id]))
    if (ids.length === 0) { return }
    await Promise.all(ids.map((id) => this.splice(id).closeSplice(id, code, reason).catch(() => {})))
    // Re-read: other phones came and went during the calls. One gone by now was released already.
    const current = await this.conns()
    const closed = ids.flatMap((id) => (current[id] ? [[id, current[id]] as const] : []))
    if (closed.length === 0) { return }
    for (const [id] of closed) { delete current[id] }
    await this.saveConns(current)
    await Promise.all(closed.map(([id, conn]) => this.releaseConn(id, conn)))
  }

  // ---------------- lifecycle ----------------

  // `goneAt`: when the control was last known alive plus the silence timeout, for a control found
  // dead later than the alarm would have found it; the orphan grace counts from then.
  protected async onSocketGone(ws: WebSocket, code: number, reason: string, goneAt = Date.now()): Promise<void> {
    const a = this.attachment(ws)
    if (!a) { return }
    // During webSocketClose the closing socket is still listed; clear it first so it can't count as live.
    this.attach(ws, null)
    if (a.k === 'control' && a.phase === 'active') { metric(this.env, 'control_close', 1, String(code), [], '', a.place) }
    // Never seated: the phase reached says where the handshake stopped (phones only see 4404).
    else if (a.k === 'control') { metric(this.env, 'control_handshake_end', 1, a.phase, [a.openedAt === undefined ? -1 : Date.now() - a.openedAt], String(code), a.place) }
    if (a.k === 'control' && a.phase === 'active' && !this.activeControl()) {
      await this.ctx.storage.put<LastControlClose>(LAST_CONTROL_CLOSE_KEY, { goneAt, closedAt: Date.now(), code })
      const session = await this.readSession()
      if (session && session.generation === a.generation) {
        const hostReason = relayHostCloseReasonFrom(reason)
        await this.saveSession({
          ...session,
          orphanedAt: goneAt,
          ...(hostReason ? { closeReason: { reason: hostReason, expiresAt: Date.now() + ASSIGNMENT_LIMITS.dormantTtlMs } } : {})
        })
      }
      // Pending phones have nobody to attach them.
      await this.closeSplices((c) => c.phase === 'pending', RELAY_CLOSE_CODE.HOST_OFFLINE, '')
    }
    await this.reschedule()
  }

  protected async reschedule(): Promise<void> {
    let next = NO_DEADLINE
    let conns: Record<string, Conn> | null = null
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.attachment(ws)
      if (!a) { continue }
      if (a.k !== 'control' || a.phase !== 'active') {
        next = Math.min(next, a.deadline)
        continue
      }
      next = Math.min(
        next,
        this.authCloseAt(a) + 1,
        (a.leaseExpiresAt ?? NO_DEADLINE - 1) + 1
      )
      if (!this.keepalive(a)) {
        next = Math.min(next, (a.lastPingAt ?? 0) + this.config.pingIntervalMs)
        continue
      }
      const seen = this.lastSeen(ws, a)
      if (a.probeAt !== undefined && a.probeAt >= seen) {
        next = Math.min(next, a.probeAt + KEEPALIVE_PROBE_MS)
        continue
      }
      // Phones attached or waiting: their splices must close on time if the host dies, so check
      // its silence when it would run out. Likewise under a keys-outage hold, so a dead host is not
      // kept until the hold ends. Otherwise no alarm for liveness at all.
      if (this.authHold(a) || Object.keys((conns ??= await this.conns())).length > 0) { next = Math.min(next, seen + this.config.silenceTimeoutMs + 1) }
    }
    const session = await this.readSession()
    // A live seat is never orphaned: a stale mark must not re-arm the alarm every millisecond.
    if (session?.orphanedAt != null && !this.activeControl()) { next = Math.min(next, session.orphanedAt + this.config.orphanGraceMs) }
    if (this.config.backend === 'object') {
      // The sweep keeps an alarm armed on every object with storage, so idle ones still get cleaned.
      let sweepAt = await this.readSweepAt()
      if (sweepAt === undefined) {
        sweepAt = Date.now() + this.config.sweepIntervalMs
        await this.saveSweepAt(sweepAt)
      }
      next = Math.min(next, sweepAt)
    }
    // An erasure index write still unacknowledged (user-index.ts). Director off: not even read.
    if (directorConfig(this.env)) {
      const indexRetryAt = (await this.ctx.storage.get<UserIndexPending>(USER_INDEX_PENDING_KEY))?.retryAt
      if (indexRetryAt !== undefined) { next = Math.min(next, indexRetryAt) }
    }
    if (next === NO_DEADLINE) {
      await this.ctx.storage.deleteAlarm()
      return
    }
    const current = await this.ctx.storage.getAlarm()
    if (current === null || current > next || current < Date.now()) {
      await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1))
    }
  }

  // ---------------- helpers ----------------

  protected attachment(ws: WebSocket): Attachment | null {
    return (ws.deserializeAttachment() as Attachment | null) ?? null
  }

  protected attach(ws: WebSocket, a: Attachment | null): void {
    ws.serializeAttachment(a)
  }

  protected send(ws: WebSocket, payload: Record<string, unknown>): void {
    try {
      ws.send(JSON.stringify(payload))
    } catch {
      // Socket already closing.
    }
  }

  protected close(ws: WebSocket, code: number, reason: string): void {
    metric(this.env, 'refuse', 1, `control:${code}`, [], reason, this.attachment(ws)?.place)
    try {
      ws.close(code, reason)
    } catch {
      // Already closed.
    }
  }
}

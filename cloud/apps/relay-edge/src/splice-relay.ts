// Pooled splice objects: each host has up to SPLICE_SLOTS of them (`<relayHostId>.<slot>`), reused
// across phone connects so a connect never pays for creating a new object. An object holds the
// phone socket and host data socket of every splice in its slot (normally one; more only when the
// host's slot hint collides) and forwards frames between them. A slow or flooding phone can only
// exhaust (or get reset) its own slot's object, never the host's control socket or other slots.
import { DurableObject } from 'cloudflare:workers'
import { HostDataAuthSchema } from '../../../packages/relay-contract/src/control-messages'
import { RelayAuthSchema } from '../../../packages/relay-contract/src/credential-messages'
import { RELAY_CLOSE_CODE } from '../../../packages/relay-contract/src/close-codes'
import { RELAY_PROTOCOL_LIMITS } from '../../../packages/relay-contract/src/protocol-limits'
import { MESSAGE_TOO_BIG, frameOver, timingSafeEqualStr } from './bytes'
import type { Env } from './env'
import { metric } from './metrics'
import { parseConnId } from './splice-slot'
import { KEY_PREFIX, NO_DEADLINE, type GuardAttachment, type SocketKind, type State } from './splice-state'

const ATTACHMENT_FLUSH_INTERVAL_MS = 10_000
const ATTACHMENT_TRAILING_FLUSH_MS = 1_000
const ATTACHMENT_FLUSH_BYTES = 512 * 1024

type CachedGuard = {
  attachment: GuardAttachment
  dirtyBytes: number
  lastFlushAt: number
  flushTimer: ReturnType<typeof setTimeout> | null
}

export class SpliceRelay extends DurableObject<Env> {
  // In-memory hot-path caches avoid per-frame DO storage reads and attachment serialization between hibernation wakes.
  // Cache hits only so closed splices and unauthenticated probes cannot grow stateCache.
  private readonly stateCache = new Map<string, State>()
  private readonly guardCache = new WeakMap<WebSocket, CachedGuard>()

  async fetch(request: Request): Promise<Response> {
    const kind = request.headers.get('x-edge-kind')
    if (kind === 'abort' && this.env.SPIKE_ADMIN === '1') { this.ctx.abort('spike reset') }
    const connId = request.headers.get('x-edge-conn-id') ?? ''
    const parsed = parseConnId(connId)
    if (!parsed) { return new Response(null, { status: 404 }) }
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket]
    const now = Date.now()
    if (kind === 'phone') {
      if ((await this.state(connId)) !== undefined) { return new Response(null, { status: 409 }) }
      await this.sweepOrphans()
      this.ctx.acceptWebSocket(server, ['phone', connId])
      const place = request.headers.get('x-edge-place') ?? undefined
      metric(this.env, 'phone_open', 1, '', [], '', place)
      server.serializeAttachment({ silentBytes: 0, windowStart: now, place } satisfies GuardAttachment)
      await this.save({
        connId,
        relayHostId: parsed.relayHostId,
        phase: 'auth',
        deadline: now + RELAY_PROTOCOL_LIMITS.firstFrameDeadlineMs
      })
    } else if (kind === 'data') {
      const state = await this.state(connId)
      if (!state || state.phase !== 'pending' || this.socket(connId, 'data')) {
        // Unknown or already-attached connection: same answer as a bad ticket.
        this.ctx.acceptWebSocket(server, ['reject'])
        server.close(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host data ticket')
        return new Response(null, { status: 101, webSocket: client })
      }
      this.ctx.acceptWebSocket(server, ['data', connId])
      server.serializeAttachment({ silentBytes: 0, windowStart: now, place: request.headers.get('x-edge-place') ?? undefined } satisfies GuardAttachment)
    } else {
      return new Response(null, { status: 404 })
    }
    await this.reschedule()
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const id = this.identify(ws)
    if (!id) { return }
    const state = await this.state(id.connId)
    if (!state) { return }
    if (state.phase === 'spliced') { return this.forward(ws, id.connId, id.kind, message) }
    if (id.kind === 'phone') {
      if (state.phase === 'auth') { await this.onRelayAuth(ws, state, message) }
      return // pending: the phone waits for relay-hello before sending E2EE frames
    }
    await this.onHostDataAuth(ws, state, message)
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    await this.teardown(ws, code)
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.teardown(ws, 1006)
  }

  // ---------------- RPC from HostRelay ----------------

  async closeSplice(connId: string, code: number, reason: string): Promise<void> {
    for (const ws of this.ctx.getWebSockets(connId)) { this.close(ws, code, reason) }
    await this.forget(connId)
    await this.reschedule()
  }

  async isAlive(connId: string): Promise<boolean> {
    if ((await this.state(connId)) === undefined) { return false }
    if (this.socket(connId, 'phone') !== null) { return true }
    await this.forget(connId) // its sockets died in a reset; drop the leftover state
    await this.reschedule()
    return false
  }

  // ---------------- phone auth ----------------

  private async onRelayAuth(ws: WebSocket, state: State, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') {
      this.close(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'binary relay-auth')
      return
    }
    let credential: string
    try {
      const { type, ...rest } = JSON.parse(message) as Record<string, unknown>
      const auth = RelayAuthSchema.safeParse(rest)
      if (type !== 'relay-auth' || !auth.success) { throw new Error('relay-auth') }
      credential = auth.data.credential
    } catch {
      this.phoneFail(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL)
      return
    }
    const started = Date.now()
    const host = this.host(state.relayHostId)
    let result: Awaited<ReturnType<typeof host.authorizePhone>>
    try {
      result = await host.authorizePhone(state.connId, credential)
    } catch {
      // Transient edge failure must never look like a bad credential (4401 disables phones).
      this.phoneFail(ws, RELAY_CLOSE_CODE.DRAINING)
      return
    }
    if (this.env.SPIKE_ADMIN === '1') { console.log(`spike_rpc_authorize_ms=${Date.now() - started}`) }
    if (!result.ok) {
      this.phoneFail(ws, result.code, result.reason)
      return
    }
    await this.save({
      ...state,
      phase: 'pending',
      connTicket: result.connTicket,
      generation: result.generation,
      deadline: Date.now() + RELAY_PROTOCOL_LIMITS.hostAttachDeadlineMs
    })
    await this.reschedule()
  }

  // ---------------- host data auth ----------------

  private async onHostDataAuth(ws: WebSocket, state: State, message: string | ArrayBuffer): Promise<void> {
    let ok = false
    if (typeof message === 'string' && state.phase === 'pending') {
      try {
        const { type, ...body } = JSON.parse(message) as Record<string, unknown>
        const auth = HostDataAuthSchema.safeParse(body)
        ok =
          type === 'host-data-auth' &&
          auth.success &&
          timingSafeEqualStr(auth.data.connTicket, state.connTicket ?? '') &&
          auth.data.generation === state.generation
      } catch {
        ok = false
      }
    }
    const phone = this.socket(state.connId, 'phone')
    if (!ok || !phone) {
      this.close(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host data ticket')
      return
    }
    // The host object persists the connection basis, then hands back the phone's relay-hello.
    const confirmed = await this.host(state.relayHostId)
      .confirmSplice(state.connId, state.generation ?? -1)
      .catch(() => ({ ok: false as const, code: RELAY_CLOSE_CODE.LIMIT_EXCEEDED }))
    if (!confirmed.ok) {
      if (confirmed.code === RELAY_CLOSE_CODE.LIMIT_EXCEEDED) {
        // As the cells when the basis write fails: both legs 4429.
        this.phoneFail(phone, RELAY_CLOSE_CODE.LIMIT_EXCEEDED)
        this.close(ws, RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'basis persistence failed')
        await this.forget(state.connId)
        await this.reschedule()
      } else {
        this.close(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host data ticket')
      }
      return
    }
    await this.save({ ...state, phase: 'spliced', connTicket: undefined, deadline: NO_DEADLINE })
    this.send(phone, { type: 'relay-hello', ...confirmed.hello })
    await this.reschedule()
  }

  // ---------------- splice ----------------

  private forward(from: WebSocket, connId: string, kind: SocketKind, message: string | ArrayBuffer): void {
    if (frameOver(message, RELAY_PROTOCOL_LIMITS.maxFrameBytes)) {
      for (const ws of this.ctx.getWebSockets(connId)) { this.close(ws, MESSAGE_TOO_BIG, 'frame too large') }
      return
    }
    const peer = this.socket(connId, kind === 'phone' ? 'data' : 'phone')
    if (!peer) { return }
    const now = Date.now()
    // The sender spoke, so its own inbound direction is evidently being read.
    const fromEntry = this.guard(from, now)
    const fromGuard = fromEntry.attachment
    const size = typeof message === 'string' ? message.length : message.byteLength
    const silentBytesReset = fromGuard.silentBytes !== 0
    if (silentBytesReset) {
      fromGuard.silentBytes = 0
      fromGuard.windowStart = now
    }
    fromGuard.sentBytes = (fromGuard.sentBytes ?? 0) + size
    fromGuard.sentFrames = (fromGuard.sentFrames ?? 0) + 1
    fromEntry.dirtyBytes += size
    const budget = Number(this.env.SPLICE_SILENT_BYTES_MAX ?? '0')
    if (
      (silentBytesReset && budget > 0) ||
      fromEntry.dirtyBytes >= ATTACHMENT_FLUSH_BYTES ||
      now - fromEntry.lastFlushAt >= ATTACHMENT_FLUSH_INTERVAL_MS
    ) {
      this.flushGuard(from, fromEntry, now)
    } else {
      this.scheduleTrailingFlush(from, fromEntry)
    }
    if (budget > 0) {
      const peerEntry = this.guard(peer, now)
      const g = peerEntry.attachment
      const windowMs = Number(this.env.SPLICE_SILENT_WINDOW_MS ?? '10000')
      if (now - g.windowStart > windowMs) {
        g.silentBytes = size
        g.windowStart = now
      } else {
        g.silentBytes += size
      }
      peerEntry.dirtyBytes += size
      if (
        g.silentBytes > budget ||
        peerEntry.dirtyBytes >= ATTACHMENT_FLUSH_BYTES ||
        now - peerEntry.lastFlushAt >= ATTACHMENT_FLUSH_INTERVAL_MS
      ) {
        this.flushGuard(peer, peerEntry, now)
      } else {
        this.scheduleTrailingFlush(peer, peerEntry)
      }
      if (g.silentBytes > budget) {
        for (const ws of this.ctx.getWebSockets(connId)) { this.close(ws, RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'splice flood') }
        return
      }
    }
    try {
      peer.send(message)
    } catch {
      // Peer closing; teardown follows.
    }
  }

  // ---------------- lifecycle ----------------

  private async teardown(ws: WebSocket, code: number): Promise<void> {
    const id = this.identify(ws)
    if (!id) { return }
    const state = await this.state(id.connId)
    if (!state) { return }
    // [bytes to host, frames to host, bytes to phone, frames to phone], from cached or hydrated attachments.
    const sent = (k: SocketKind) => {
      const peer = k === id.kind ? ws : this.socket(id.connId, k)
      const cached = peer ? this.guardCache.get(peer) : undefined
      if (cached?.flushTimer !== null && cached?.flushTimer !== undefined) {
        clearTimeout(cached.flushTimer)
        cached.flushTimer = null
      }
      const g = peer
        ? (cached?.attachment ?? (peer.deserializeAttachment() as GuardAttachment | undefined))
        : undefined
      return [g?.sentBytes ?? 0, g?.sentFrames ?? 0]
    }
    const counters = [...sent('phone'), ...sent('data')]
    const place = this.place(ws)
    metric(this.env, 'phone_close', 1, `${id.kind}:${code}`, [], '', place)
    metric(this.env, 'splice_bytes', counters[0] + counters[2], '', counters, '', place)
    const reason = code === 1000 ? '' : 'peer dropped'
    for (const other of this.ctx.getWebSockets(id.connId)) {
      if (other !== ws) { this.close(other, RELAY_CLOSE_CODE.PEER_DROPPED, reason) }
    }
    await this.forget(id.connId)
    await this.reschedule()
    await this.host(state.relayHostId).spliceClosed(state.connId).catch(() => {})
  }

  async alarm(): Promise<void> {
    const now = Date.now()
    for (const state of await this.states()) {
      if (now < state.deadline) { continue }
      const phone = this.socket(state.connId, 'phone')
      if (state.phase === 'pending') {
        // OTA phones redial this edge once, quickly: the control is still seated here.
        if (phone) { this.phoneFail(phone, RELAY_CLOSE_CODE.HOST_OFFLINE, 'attach-timeout') }
      } else if (phone) {
        this.close(phone, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'first frame timeout')
      }
      const data = this.socket(state.connId, 'data')
      if (data) { this.close(data, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'first frame timeout') }
      await this.forget(state.connId)
      await this.host(state.relayHostId).spliceClosed(state.connId).catch(() => {})
    }
    await this.reschedule()
  }

  private async reschedule(): Promise<void> {
    const next = Math.min(NO_DEADLINE, ...(await this.states()).map((s) => s.deadline))
    if (next === NO_DEADLINE) {
      await this.ctx.storage.deleteAlarm()
      return
    }
    await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1))
  }

  // ---------------- helpers ----------------

  private guard(ws: WebSocket, now: number): CachedGuard {
    let entry = this.guardCache.get(ws)
    if (!entry) {
      entry = {
        attachment: (ws.deserializeAttachment() as GuardAttachment | undefined) ?? {
          silentBytes: 0,
          windowStart: now
        },
        dirtyBytes: 0,
        lastFlushAt: now,
        flushTimer: null
      }
      this.guardCache.set(ws, entry)
    }
    return entry
  }

  private scheduleTrailingFlush(ws: WebSocket, entry: CachedGuard): void {
    if (entry.flushTimer !== null) {
      return
    }
    entry.flushTimer = setTimeout(() => {
      entry.flushTimer = null
      if (entry.dirtyBytes > 0) {
        this.flushGuard(ws, entry, Date.now())
      }
    }, ATTACHMENT_TRAILING_FLUSH_MS)
  }

  private flushGuard(ws: WebSocket, entry: CachedGuard, now: number): void {
    if (entry.flushTimer !== null) {
      clearTimeout(entry.flushTimer)
      entry.flushTimer = null
    }
    try {
      ws.serializeAttachment(entry.attachment)
    } catch {
      // Socket already closed before trailing flush ran.
    }
    entry.dirtyBytes = 0
    entry.lastFlushAt = now
  }

  private async state(connId: string): Promise<State | undefined> {
    const cached = this.stateCache.get(connId)
    if (cached !== undefined) {
      return cached
    }
    const loaded = await this.ctx.storage.get<State>(KEY_PREFIX + connId)
    if (loaded !== undefined) {
      this.stateCache.set(connId, loaded)
    }
    return loaded
  }

  private async states(): Promise<State[]> {
    return [...(await this.ctx.storage.list<State>({ prefix: KEY_PREFIX })).values()]
  }

  private async save(state: State): Promise<void> {
    this.stateCache.set(state.connId, state)
    await this.ctx.storage.put<State>(KEY_PREFIX + state.connId, state)
  }

  // A reset drops sockets without close events. Every live splice has its phone socket from the
  // start, so state without one is left over and can go (the host prunes its own bookkeeping).
  private async sweepOrphans(): Promise<void> {
    for (const state of await this.states()) {
      if (this.socket(state.connId, 'phone') === null) { await this.forget(state.connId) }
    }
  }

  // Closed splices are deleted, not kept: the object is reused and connIds are never reused.
  private async forget(connId: string): Promise<void> {
    this.stateCache.delete(connId)
    await this.ctx.storage.delete(KEY_PREFIX + connId)
  }

  private host(relayHostId: string) {
    return this.env.HOST_RELAY.get(this.env.HOST_RELAY.idFromName(relayHostId))
  }

  private identify(ws: WebSocket): { kind: SocketKind; connId: string } | null {
    const [kind, connId] = this.ctx.getTags(ws)
    if ((kind !== 'phone' && kind !== 'data') || !connId) { return null }
    return { kind, connId }
  }

  private socket(connId: string, kind: SocketKind): WebSocket | null {
    return this.ctx.getWebSockets(connId).find((ws) => this.ctx.getTags(ws)[0] === kind) ?? null
  }

  // As the cells' rejectClient: a strict relay-hello with only ok/code, the reason on the close.
  private phoneFail(ws: WebSocket, code: number, reason?: string): void {
    this.send(ws, { type: 'relay-hello', ok: false, code })
    this.close(ws, code, reason ?? 'relay connection rejected')
  }

  private send(ws: WebSocket, payload: Record<string, unknown>): void {
    try {
      ws.send(JSON.stringify(payload))
    } catch {
      // Socket already closing.
    }
  }

  private place(ws: WebSocket): string | undefined {
    const cached = this.guardCache.get(ws)
    if (cached) {
      return cached.attachment.place
    }
    try {
      return (ws.deserializeAttachment() as GuardAttachment | null)?.place
    } catch {
      return undefined
    }
  }

  private close(ws: WebSocket, code: number, reason: string): void {
    const kind = this.identify(ws)?.kind ?? 'splice'
    metric(this.env, 'refuse', 1, `${kind}:${code}`, [], reason, this.place(ws))
    try {
      ws.close(code, reason)
    } catch {
      // Already closed.
    }
  }
}

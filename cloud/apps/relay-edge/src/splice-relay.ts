// Pooled splice objects: each host has up to SPLICE_SLOTS of them (`<relayHostId>.<slot>`), reused
// across phone connects so a connect never pays for creating a new object. An object holds the
// phone socket and host data socket of every splice in its slot (normally one; more only when the
// host's slot hint collides) and forwards frames between them. A slow or flooding phone can only
// exhaust (or get reset) its own slot's object, never the host's control socket or other slots.
import { DurableObject } from 'cloudflare:workers'
import {
  HostDataAuthSchema,
  MAX_EARLY_E2EE_HEADER_BYTES,
  RELAY_HOST_DATA_ATTACHED_HEADER,
  RELAY_HOST_DATA_E2EE_READY_FORWARDED_HEADER,
  RELAY_HOST_DATA_E2EE_READY_HEADER,
  RELAY_HOST_DATA_GENERATION_HEADER,
  RELAY_HOST_DATA_TICKET_HEADER,
  RELAY_PHONE_AUTH_HEADER,
  RELAY_PHONE_E2EE_HELLO_HEADER,
  decodeEarlyE2eeHeader,
  decodeRelayPhoneAuthHeader
} from '../../../packages/relay-contract/src/control-messages'
import { RelayAuthSchema } from '../../../packages/relay-contract/src/credential-messages'
import { RELAY_CLOSE_CODE } from '../../../packages/relay-contract/src/close-codes'
import { RELAY_PROTOCOL_LIMITS } from '../../../packages/relay-contract/src/protocol-limits'
import { MESSAGE_TOO_BIG, frameOver, timingSafeEqualStr } from './bytes'
import { edgeConfig, type Env } from './env'
import { metric } from './metrics'
import { parseConnId } from './splice-slot'
import { bothSilent, noteHeard, silentMs, type SlotDetail } from './slot-census'
import { objectColo } from './object-colo'
import { KEY_PREFIX, NO_DEADLINE, type GuardAttachment, type SocketKind, type State } from './splice-state'

const ATTACHMENT_FLUSH_INTERVAL_MS = 10_000
const ATTACHMENT_TRAILING_FLUSH_MS = 1_000
const ATTACHMENT_FLUSH_BYTES = 512 * 1024
// Match mobile's 30s awaiting-hello stage budget so slow authorizePhone RPCs do not trip first-frame timeout.
const HEADER_PHONE_AUTH_DEADLINE_MS = 30_000
const ENDED_PENDING_MAX = 32

type CachedGuard = {
  attachment: GuardAttachment
  dirtyBytes: number
  lastFlushAt: number
  flushTimer: ReturnType<typeof setTimeout> | null
}

export class SpliceRelay extends DurableObject<Env> {
  // In-memory hot-path caches load all slot splices once per wake so fetch/message/reschedule avoid repeating DO storage reads.
  private readonly stateCache = new Map<string, State>()
  private statesLoaded = false
  private statesLoadPromise: Promise<void> | null = null
  private lastScheduledAlarm: number | null | undefined = undefined
  private readonly authInFlight = new Map<string, Promise<void>>()
  private readonly dataAttachInFlight = new Set<string>()
  private readonly closedDuringAuth = new Map<string, { code: number; reason: string }>()
  private readonly guardCache = new WeakMap<WebSocket, CachedGuard>()
  // Connections that ended before their desktop attached, to time a late one. In memory only: a late
  // desktop comes within seconds, before the object sleeps.
  private readonly endedPending = new Map<string, { at: number; why: 'timeout' | 'phone_gone' | 'data_gone' | 'closed' }>()
  private coloReported = false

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
      const place = request.headers.get('x-edge-place') ?? undefined
      const earlyAuthHeader = request.headers.get(RELAY_PHONE_AUTH_HEADER)
      if (earlyAuthHeader !== null) {
        const credential = decodeRelayPhoneAuthHeader(earlyAuthHeader)
        const auth = RelayAuthSchema.safeParse({
          v: 1,
          mode: 'connect',
          credential: credential ?? ''
        })
        if (!auth.success) {
          this.ctx.acceptWebSocket(server, ['reject'])
          this.phoneFail(server, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL)
          return new Response(null, { status: 101, webSocket: client })
        }
        const earlyE2eeHello =
          decodeEarlyE2eeHeader(
            request.headers.get(RELAY_PHONE_E2EE_HELLO_HEADER),
            MAX_EARLY_E2EE_HEADER_BYTES
          ) ?? undefined
        // Accept and return 101 immediately so authorizePhone RPC latency counts against awaiting-hello rather than socket-open.
        this.ctx.acceptWebSocket(server, ['phone', connId])
        metric(this.env, 'phone_open', 1, '', [], '', place)
        server.serializeAttachment({ silentBytes: 0, windowStart: now, openedAt: now, place } satisfies GuardAttachment)
        await this.save({
          connId,
          relayHostId: parsed.relayHostId,
          phase: 'auth',
          deadline: now + HEADER_PHONE_AUTH_DEADLINE_MS,
          expectRedundantAuth: true
        })
        await this.reschedule()
        const authTask = this.completeHeaderPhoneAuth(
          server,
          connId,
          parsed.relayHostId,
          auth.data.credential,
          earlyE2eeHello
        ).finally(() => {
          if (this.authInFlight.get(connId) === authTask) {
            this.authInFlight.delete(connId)
          }
        })
        this.authInFlight.set(connId, authTask)
        this.ctx.waitUntil(authTask)
        return new Response(null, { status: 101, webSocket: client })
      }
      this.ctx.acceptWebSocket(server, ['phone', connId])
      metric(this.env, 'phone_open', 1, '', [], '', place)
      server.serializeAttachment({ silentBytes: 0, windowStart: now, openedAt: now, place } satisfies GuardAttachment)
      await this.save({
        connId,
        relayHostId: parsed.relayHostId,
        phase: 'auth',
        deadline: now + RELAY_PROTOCOL_LIMITS.firstFrameDeadlineMs
      })
    } else if (kind === 'data') {
      const pendingAuth = this.authInFlight.get(connId)
      if (pendingAuth) {
        await pendingAuth
      }
      const state = await this.state(connId)
      if (
        !state ||
        state.phase !== 'pending' ||
        this.socket(connId, 'data') ||
        this.dataAttachInFlight.has(connId)
      ) {
        // Unknown, already-attached, or attach-in-flight connection: same answer as a bad ticket.
        this.dataRefusedMetric(connId, state, request)
        this.ctx.acceptWebSocket(server, ['reject'])
        server.close(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host data ticket')
        return new Response(null, { status: 101, webSocket: client })
      }
      const ticketHeader = request.headers.get(RELAY_HOST_DATA_TICKET_HEADER)
      const generationHeader = request.headers.get(RELAY_HOST_DATA_GENERATION_HEADER)
      if (ticketHeader !== null && generationHeader !== null) {
        const parsedGen = /^\d+$/.test(generationHeader) ? Number(generationHeader) : Number.NaN
        const auth = HostDataAuthSchema.safeParse({ v: 1, connTicket: ticketHeader, generation: parsedGen })
        const phone = this.socket(connId, 'phone')
        const ok =
          auth.success &&
          timingSafeEqualStr(auth.data.connTicket, state.connTicket ?? '') &&
          auth.data.generation === state.generation
        if (!ok || !phone) {
          this.dataRefusedMetric(connId, state, request)
          this.ctx.acceptWebSocket(server, ['reject'])
          server.close(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host data ticket')
          return new Response(null, { status: 101, webSocket: client })
        }
        const earlyE2eeReady = state.earlyE2eeRequested
          ? decodeEarlyE2eeHeader(
              request.headers.get(RELAY_HOST_DATA_E2EE_READY_HEADER),
              MAX_EARLY_E2EE_HEADER_BYTES
            )
          : null
        // Claim the data slot synchronously before returning 101 and persisting basis so no second socket can attach and slow storage does not inflate desktop open time.
        this.dataAttachInFlight.add(connId)
        this.ctx.acceptWebSocket(server, ['data', connId])
        server.serializeAttachment({ silentBytes: 0, windowStart: now, openedAt: now, place: request.headers.get('x-edge-place') ?? undefined } satisfies GuardAttachment)
        this.stateCache.set(connId, { ...state, expectRedundantHostAuth: true })
        const attachTask = this.completeHeaderDataAttach(server, state, earlyE2eeReady).finally(() => {
          this.dataAttachInFlight.delete(connId)
        })
        this.ctx.waitUntil(attachTask)
        return new Response(null, {
          status: 101,
          webSocket: client,
          headers: {
            [RELAY_HOST_DATA_ATTACHED_HEADER]: '1',
            ...(earlyE2eeReady !== null ? { [RELAY_HOST_DATA_E2EE_READY_FORWARDED_HEADER]: '1' } : {})
          }
        })
      }
      this.ctx.acceptWebSocket(server, ['data', connId])
      server.serializeAttachment({ silentBytes: 0, windowStart: now, openedAt: now, place: request.headers.get('x-edge-place') ?? undefined } satisfies GuardAttachment)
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
    if (id.kind === 'phone' && state.expectRedundantAuth) {
      const updated: State = { ...state, expectRedundantAuth: false }
      await this.save(updated)
      // Phones sending upgrade-header auth also send a fallback relay-auth on open for older relays.
      if (typeof message === 'string' && message.startsWith('{"type":"relay-auth"')) {
        return
      }
      if (updated.phase === 'spliced') {
        return this.forward(ws, id.connId, id.kind, message)
      }
      return
    }
    if (id.kind === 'data' && state.expectRedundantHostAuth) {
      const updated: State = { ...state, expectRedundantHostAuth: false }
      await this.save(updated)
      // If a proxy strips x-orca-data-attached on 101, the desktop sends one fallback host-data-auth frame.
      if (typeof message === 'string' && message.startsWith('{"type":"host-data-auth"')) {
        return
      }
      if (updated.phase === 'spliced') {
        return this.forward(ws, id.connId, id.kind, message)
      }
      return
    }
    if (state.phase === 'spliced') { return this.forward(ws, id.connId, id.kind, message) }
    if (id.kind === 'phone') {
      if (state.phase === 'auth' && !this.authInFlight.has(id.connId)) {
        await this.onRelayAuth(ws, state, message)
      }
      return // pending or header-auth in flight: phone waits for relay-hello before sending E2EE frames
    }
    if (this.dataAttachInFlight.has(id.connId)) { return }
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
    if (this.authInFlight.has(connId)) {
      this.closedDuringAuth.set(connId, { code, reason })
    }
    for (const ws of this.ctx.getWebSockets(connId)) { this.close(ws, code, reason) }
    const state = await this.state(connId).catch(() => undefined)
    if (state?.phase === 'pending') { this.noteEndedPending(connId, 'closed') }
    await this.forget(connId)
    await this.reschedule()
  }

  // `detail`: a live splice answers with its SlotDetail instead of true.
  async isAlive(connId: string, detail = false): Promise<boolean | SlotDetail> {
    if (this.authInFlight.has(connId)) {
      return !this.closedDuringAuth.has(connId)
    }
    const state = await this.state(connId)
    if (state === undefined) { return false }
    if (this.socket(connId, 'phone') !== null) { return detail && state.phase === 'spliced' ? this.slotDetail(connId) : true }
    await this.forget(connId) // its sockets died in a reset; drop the leftover state
    await this.reschedule()
    return false
  }

  // Closes a splice only if both sides are still silent now. 4408, as when a peer drops: shipped
  // phones redial with backoff and shipped desktops end that phone's session; neither reads it as a
  // verdict on the credential (4401), the host (4404) or the cell (4409, 4503).
  async closeIfSilent(connId: string, silentForMs: number): Promise<boolean> {
    if ((await this.state(connId))?.phase !== 'spliced' || !bothSilent(this.slotDetail(connId), silentForMs)) { return false }
    await this.closeSplice(connId, RELAY_CLOSE_CODE.PEER_DROPPED, 'replaced by same device')
    return true
  }

  private slotDetail(connId: string): SlotDetail {
    const now = Date.now()
    const phone = this.guardOf(this.socket(connId, 'phone'))
    return {
      ageMs: phone?.openedAt === undefined ? null : Math.max(0, now - phone.openedAt),
      phoneSilentMs: silentMs(phone, now),
      hostSilentMs: silentMs(this.guardOf(this.socket(connId, 'data')), now)
    }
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
      hostPlace: result.hostPlace,
      deadline: Date.now() + RELAY_PROTOCOL_LIMITS.hostAttachDeadlineMs
    })
    await this.reschedule()
  }

  private async completeHeaderPhoneAuth(
    server: WebSocket,
    connId: string,
    relayHostId: string,
    credential: string,
    earlyE2eeHello: string | undefined
  ): Promise<void> {
    const started = Date.now()
    const host = this.host(relayHostId)
    let result: Awaited<ReturnType<typeof host.authorizePhone>>
    try {
      result = await host.authorizePhone(connId, credential, earlyE2eeHello)
    } catch {
      metric(this.env, 'phone_auth', Date.now() - started, 'error', [], '', this.place(server))
      this.closedDuringAuth.delete(connId)
      if (this.socket(connId, 'phone') === server) {
        this.phoneFail(server, RELAY_CLOSE_CODE.DRAINING)
      }
      await this.forget(connId)
      await this.reschedule()
      // Acquire a fresh stub: Cloudflare marks a DO stub unusable after an RPC exception.
      await this.host(relayHostId).spliceClosed(connId).catch(() => {})
      return
    }
    const earlyClose = this.closedDuringAuth.get(connId)
    this.closedDuringAuth.delete(connId)
    const authLabel = earlyClose ? 'closed' : result.ok ? 'ok' : `refused:${result.code}`
    metric(this.env, 'phone_auth', Date.now() - started, authLabel, [], '', this.place(server))
    if (this.env.SPIKE_ADMIN === '1') { console.log(`spike_rpc_authorize_ms=${Date.now() - started}`) }
    const latestState = await this.state(connId)
    if (earlyClose) {
      if (this.socket(connId, 'phone') === server) {
        this.phoneFail(server, earlyClose.code, earlyClose.reason)
      }
      await this.forget(connId)
      await this.reschedule()
      return
    }
    if (!result.ok) {
      if (this.socket(connId, 'phone') === server) {
        this.phoneFail(server, result.code, result.reason)
      }
      await this.forget(connId)
      await this.reschedule()
      return
    }
    if (this.socket(connId, 'phone') !== server || !latestState || latestState.phase !== 'auth') {
      await host.spliceClosed(connId).catch(() => {})
      return
    }
    await this.save({
      ...latestState,
      phase: 'pending',
      connTicket: result.connTicket,
      generation: result.generation,
      hostPlace: result.hostPlace,
      deadline: Date.now() + RELAY_PROTOCOL_LIMITS.hostAttachDeadlineMs,
      ...(result.e2eeHelloSent ? { earlyE2eeRequested: true } : {})
    })
    await this.reschedule()
  }

  private async completeHeaderDataAttach(
    server: WebSocket,
    state: State,
    earlyE2eeReady: string | null
  ): Promise<void> {
    const confirmed = await this.host(state.relayHostId)
      .confirmSplice(state.connId, state.generation ?? -1, earlyE2eeReady !== null)
      .catch(() => ({ ok: false as const, code: RELAY_CLOSE_CODE.LIMIT_EXCEEDED }))
    if (!confirmed.ok) {
      this.hostRefusedMetric(server, confirmed.code)
      const livePhone = this.socket(state.connId, 'phone')
      if (confirmed.code === RELAY_CLOSE_CODE.LIMIT_EXCEEDED) {
        if (livePhone) {
          this.phoneFail(livePhone, RELAY_CLOSE_CODE.LIMIT_EXCEEDED)
        }
        if (this.socket(state.connId, 'data') === server) {
          this.close(server, RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'basis persistence failed')
        }
        await this.forget(state.connId)
        await this.reschedule()
        await this.host(state.relayHostId).spliceClosed(state.connId).catch(() => {})
      } else if (this.socket(state.connId, 'data') === server) {
        this.close(server, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host data ticket')
      }
      return
    }
    const livePhone = this.socket(state.connId, 'phone')
    const liveData = this.socket(state.connId, 'data')
    const latestState = await this.state(state.connId)
    if (!livePhone || liveData !== server || !latestState || latestState.phase !== 'pending') {
      if (liveData === server) {
        this.close(server, RELAY_CLOSE_CODE.PEER_DROPPED, 'peer dropped')
      }
      await this.forget(state.connId)
      await this.reschedule()
      await this.host(state.relayHostId).spliceClosed(state.connId).catch(() => {})
      return
    }
    await this.save({
      ...latestState,
      phase: 'spliced',
      connTicket: undefined,
      deadline: NO_DEADLINE
    })
    this.send(livePhone, { type: 'relay-hello', ...confirmed.hello })
    if (earlyE2eeReady !== null) {
      try {
        livePhone.send(earlyE2eeReady)
      } catch {
        // Socket already closing.
      }
    }
    this.reportColo(livePhone, server)
    await this.reschedule()
  }

  // ---------------- host data auth ----------------

  private async onHostDataAuth(ws: WebSocket, state: State, message: string | ArrayBuffer): Promise<void> {
    if (this.dataAttachInFlight.has(state.connId) || this.socket(state.connId, 'data') !== ws) {
      this.close(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host data ticket')
      return
    }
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
      if (edgeConfig(this.env).slotMetrics) { metric(this.env, 'data_refused', -1, 'bad_ticket', [], '', this.place(ws)) }
      this.close(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host data ticket')
      return
    }
    this.dataAttachInFlight.add(state.connId)
    try {
      // The host object persists the connection basis, then hands back the phone's relay-hello.
      const confirmed = await this.host(state.relayHostId)
        .confirmSplice(state.connId, state.generation ?? -1)
        .catch(() => ({ ok: false as const, code: RELAY_CLOSE_CODE.LIMIT_EXCEEDED }))
      if (!confirmed.ok) {
        this.hostRefusedMetric(ws, confirmed.code)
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
      const livePhone = this.socket(state.connId, 'phone')
      const latestState = await this.state(state.connId)
      if (
        !livePhone ||
        this.socket(state.connId, 'data') !== ws ||
        !latestState ||
        latestState.phase !== 'pending'
      ) {
        this.close(ws, RELAY_CLOSE_CODE.PEER_DROPPED, 'peer dropped')
        await this.forget(state.connId)
        await this.reschedule()
        await this.host(state.relayHostId).spliceClosed(state.connId).catch(() => {})
        return
      }
      await this.save({ ...latestState, phase: 'spliced', connTicket: undefined, deadline: NO_DEADLINE })
      this.send(livePhone, { type: 'relay-hello', ...confirmed.hello })
      this.reportColo(livePhone, ws)
      await this.reschedule()
    } finally {
      this.dataAttachInFlight.delete(state.connId)
    }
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
    noteHeard(fromGuard, now)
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
    if (id.kind === 'phone' && state.phase === 'auth' && this.authInFlight.has(id.connId)) {
      // deadline is not rewritten while the phase is auth, so this is ms since the upgrade.
      metric(this.env, 'phone_auth', Date.now() - (state.deadline - HEADER_PHONE_AUTH_DEADLINE_MS), 'abandoned', [], '', place)
    }
    metric(this.env, 'phone_close', 1, `${id.kind}:${code}`, [], state.phase, place)
    metric(this.env, 'splice_bytes', counters[0] + counters[2], '', counters, '', place)
    if (state.phase === 'pending') { this.noteEndedPending(id.connId, id.kind === 'phone' ? 'phone_gone' : 'data_gone') }
    const reason = code === 1000 ? '' : 'peer dropped'
    for (const other of this.ctx.getWebSockets(id.connId)) {
      if (other !== ws) { this.close(other, RELAY_CLOSE_CODE.PEER_DROPPED, reason) }
    }
    await this.forget(id.connId)
    await this.reschedule()
    await this.host(state.relayHostId).spliceClosed(state.connId).catch(() => {})
  }

  async alarm(): Promise<void> {
    this.lastScheduledAlarm = null
    const now = Date.now()
    for (const state of await this.states()) {
      if (now < state.deadline) { continue }
      const phone = this.socket(state.connId, 'phone')
      if (state.phase === 'pending') {
        this.noteEndedPending(state.connId, 'timeout')
        if (phone && edgeConfig(this.env).slotMetrics) {
          const label = this.socket(state.connId, 'data') ? 'data_unproven' : 'no_data'
          metric(this.env, 'attach_timeout', 1, label, [now - state.deadline], state.hostPlace, this.place(phone))
        }
        // OTA phones redial this edge once, quickly: the control is still seated here.
        if (phone) { this.phoneFail(phone, RELAY_CLOSE_CODE.HOST_OFFLINE, 'attach-timeout') }
      } else if (state.phase === 'auth' && this.authInFlight.has(state.connId)) {
        // Header auth already arrived; an expired in-flight authorizePhone RPC is transient, not bad credentials.
        if (phone) { this.phoneFail(phone, RELAY_CLOSE_CODE.DRAINING, 'authorization timeout') }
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
      if (this.lastScheduledAlarm !== null) {
        await this.ctx.storage.deleteAlarm()
        this.lastScheduledAlarm = null
      }
      return
    }
    const target = Math.max(next, Date.now() + 1)
    if (this.lastScheduledAlarm !== target) {
      await this.ctx.storage.setAlarm(target)
      this.lastScheduledAlarm = target
    }
  }

  // ---------------- slot metrics ----------------

  private noteEndedPending(connId: string, why: 'timeout' | 'phone_gone' | 'data_gone' | 'closed'): void {
    this.endedPending.set(connId, { at: Date.now(), why })
    if (this.endedPending.size > ENDED_PENDING_MAX) { this.endedPending.delete(this.endedPending.keys().next().value!) }
  }

  private dataRefusedMetric(connId: string, state: State | undefined, request: Request): void {
    if (!edgeConfig(this.env).slotMetrics) { return }
    const ended = state ? undefined : this.endedPending.get(connId)
    const label = ended
      ? `late:${ended.why}`
      : !state
        ? 'unknown'
        : this.socket(connId, 'data') || this.dataAttachInFlight.has(connId)
          ? 'duplicate'
          : state.phase === 'pending' ? 'bad_ticket' : 'not_pending'
    metric(this.env, 'data_refused', ended ? Date.now() - ended.at : -1, label, [], '', request.headers.get('x-edge-place') ?? undefined)
  }

  private hostRefusedMetric(data: WebSocket, code: number): void {
    if (edgeConfig(this.env).slotMetrics) { metric(this.env, 'data_refused', -1, 'host_refused', [], String(code), this.place(data)) }
  }

  // At most once per wake, after the phone has its answer; wakes that only forward frames never ask.
  private reportColo(phone: WebSocket, data: WebSocket): void {
    if (this.coloReported) { return }
    this.coloReported = true
    if (Math.random() >= edgeConfig(this.env).spliceColoSample) { return }
    const [phonePlace, dataPlace] = [this.place(phone), this.place(data)]
    this.ctx.waitUntil(objectColo().then((colo) => metric(this.env, 'splice_colo', 1, colo, [], dataPlace, phonePlace)))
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

  private async ensureStatesLoaded(): Promise<void> {
    if (this.statesLoaded) { return }
    if (!this.statesLoadPromise) {
      this.statesLoadPromise = (async () => {
        const entries = await this.ctx.storage.list<State>({ prefix: KEY_PREFIX })
        for (const state of entries.values()) {
          if (!this.stateCache.has(state.connId)) {
            this.stateCache.set(state.connId, state)
          }
        }
        this.statesLoaded = true
      })().finally(() => {
        this.statesLoadPromise = null
      })
    }
    await this.statesLoadPromise
  }

  private async state(connId: string): Promise<State | undefined> {
    await this.ensureStatesLoaded()
    return this.stateCache.get(connId)
  }

  private async states(): Promise<State[]> {
    await this.ensureStatesLoaded()
    return [...this.stateCache.values()]
  }

  private async save(state: State): Promise<void> {
    try {
      await this.ctx.storage.put<State>(KEY_PREFIX + state.connId, state)
      this.stateCache.set(state.connId, state)
    } catch (error) {
      this.statesLoaded = false
      this.stateCache.clear()
      throw error
    }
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
    try {
      await this.ctx.storage.delete(KEY_PREFIX + connId)
      this.stateCache.delete(connId)
    } catch (error) {
      this.statesLoaded = false
      this.stateCache.clear()
      throw error
    }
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
    return this.guardOf(ws)?.place
  }

  private guardOf(ws: WebSocket | null): GuardAttachment | null {
    if (!ws) { return null }
    const cached = this.guardCache.get(ws)
    if (cached) { return cached.attachment }
    try {
      return ws.deserializeAttachment() as GuardAttachment | null
    } catch {
      return null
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

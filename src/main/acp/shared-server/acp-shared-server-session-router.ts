// Routes incoming ACP notifications and server requests on a shared server to the owning lease by sessionId.
import { AcpRpcError } from '../transport/acp-errors'
import type { AcpRequestContext } from '../transport/acp-json-rpc-peer'
import type { AcpSharedServerLease } from './acp-shared-server-lease'

const MAX_EARLY_NOTIFICATIONS_PER_SESSION = 64
const MAX_EARLY_SESSIONS = 16
const MAX_UNROUTED_FRAMES = 2_000
const UNROUTED_TTL_MS = 30_000

export type AcpUnroutedFrame =
  | { kind: 'notification'; method: string; params: unknown; seq?: number }
  | { kind: 'settlement'; run: () => void; seq?: number }
  | {
      kind: 'request'
      method: string
      params: unknown
      context: AcpRequestContext
      resolve: (value: unknown) => void
      reject: (error: unknown) => void
      seq?: number
    }

export function dropUnroutedFrame(frame: AcpUnroutedFrame): void {
  if (frame.kind === 'settlement') {
    try {
      frame.run()
    } catch {
      /* ignore settlement failure while dropping unrouted frames */
    }
  } else if (frame.kind === 'request') {
    if (frame.method === 'session/request_permission') {
      frame.resolve({ outcome: { outcome: 'cancelled' } })
    } else {
      frame.reject(new AcpRpcError(-32601, `Unknown ACP client method: ${frame.method}`))
    }
  }
}

export function runUnroutedRequest(
  lease: AcpSharedServerLease,
  frame: Extract<AcpUnroutedFrame, { kind: 'request' }>
): void {
  void Promise.resolve()
    .then(() => lease.handleRequest(frame.method, frame.params, frame.context))
    .then(frame.resolve, frame.reject)
}

/** Port of CodexSharedServerUnrouted: holds frames for unclaimed sessions, capped and TTL-swept. */
export class AcpSharedServerUnrouted {
  private readonly buckets = new Map<string, { frames: AcpUnroutedFrame[]; since: number }>()
  private count = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private deferred = false

  constructor(
    private readonly opensPending: () => boolean,
    private readonly onChanged?: () => void
  ) {}

  hold(sessionId: string, frame: AcpUnroutedFrame): void {
    const bucket = this.buckets.get(sessionId) ?? { frames: [], since: Date.now() }
    bucket.frames.push(frame)
    this.buckets.set(sessionId, bucket)
    this.count += 1
    while (this.count > MAX_UNROUTED_FRAMES) {
      const oldest = this.buckets.keys().next()
      if (oldest.done) {
        this.count = 0
        break
      }
      this.discard(oldest.value)
    }
    this.timer ??= setTimeout(() => this.sweep(), UNROUTED_TTL_MS)
    this.timer.unref?.()
  }

  take(sessionId: string): AcpUnroutedFrame[] {
    const bucket = this.buckets.get(sessionId)
    if (!bucket) {
      return []
    }
    this.buckets.delete(sessionId)
    this.count -= bucket.frames.length
    this.onChanged?.()
    return bucket.frames
  }

  earliestSeq(): number | null {
    let min: number | null = null
    for (const bucket of this.buckets.values()) {
      for (const frame of bucket.frames) {
        if (frame.seq !== undefined && (min === null || frame.seq < min)) {
          min = frame.seq
        }
      }
    }
    return min
  }

  clear(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.deferred = false
    const all = [...this.buckets.values()]
    this.buckets.clear()
    this.count = 0
    all.forEach((b) => b.frames.forEach(dropUnroutedFrame))
    this.onChanged?.()
  }

  openSettled(): void {
    if (this.deferred && !this.opensPending()) {
      this.deferred = false
      this.sweep()
    }
  }

  private discard(sessionId: string): void {
    this.take(sessionId).forEach(dropUnroutedFrame)
  }

  private sweep(): void {
    this.timer = null
    if (this.opensPending()) {
      this.deferred = true
      return
    }
    const cutoff = Date.now() - UNROUTED_TTL_MS
    for (const [sessionId, bucket] of this.buckets) {
      if (bucket.since <= cutoff) {
        this.discard(sessionId)
      }
    }
    if (this.buckets.size > 0) {
      this.timer = setTimeout(() => this.sweep(), UNROUTED_TTL_MS)
      this.timer.unref?.()
    }
  }
}

function extractSessionId(params: unknown): string | null {
  if (typeof params !== 'object' || params === null || !('sessionId' in params)) {
    return null
  }
  return typeof params.sessionId === 'string' && params.sessionId.length > 0
    ? params.sessionId
    : null
}

export class AcpSharedServerSessionRouter {
  private readonly sessions = new Map<string, AcpSharedServerLease>()
  private readonly closingReservations = new Map<string, AcpSharedServerLease>()
  private readonly earlyBySession = new Map<string, { method: string; params: unknown }[]>()
  private inFlightSessionCreates = 0
  private holdUnclaimed: (sessionId: string) => boolean = () => false
  private currentSeq: () => number | undefined = () => undefined
  private onNotification: ((params: unknown) => void) | null = null
  readonly unrouted: AcpSharedServerUnrouted

  constructor(onUnroutedChanged?: () => void) {
    this.unrouted = new AcpSharedServerUnrouted(
      () => this.inFlightSessionCreates > 0,
      onUnroutedChanged
    )
  }

  configureKeep(hooks: {
    holdUnclaimed: (sessionId: string) => boolean
    currentSeq: () => number | undefined
    onNotification: (params: unknown) => void
  }): void {
    this.holdUnclaimed = hooks.holdUnclaimed
    this.currentSeq = hooks.currentSeq
    this.onNotification = hooks.onNotification
  }

  leaseFor = (sessionId: string): AcpSharedServerLease | undefined => this.sessions.get(sessionId)

  beginSessionCreate(): void {
    this.inFlightSessionCreates += 1
  }

  endSessionCreate(): void {
    this.inFlightSessionCreates = Math.max(0, this.inFlightSessionCreates - 1)
    if (this.inFlightSessionCreates === 0) {
      this.earlyBySession.clear()
    }
    this.unrouted.openSettled()
  }

  register(sessionId: string, lease: AcpSharedServerLease): AcpUnroutedFrame[] {
    if (sessionId.length === 0) {
      throw new Error('ACP sessionId must be non-empty')
    }
    const existing = this.sessions.get(sessionId)
    if (existing && existing !== lease) {
      throw new Error(`ACP session ${sessionId} is already bound to another lease`)
    }
    const reserved = this.closingReservations.get(sessionId)
    if (reserved && reserved !== lease) {
      throw new Error(`ACP session ${sessionId} is awaiting cleanup by another lease`)
    }
    this.sessions.set(sessionId, lease)
    const early = this.earlyBySession.get(sessionId)
    if (early) {
      this.earlyBySession.delete(sessionId)
    }
    const buffered: AcpUnroutedFrame[] = early
      ? early.map((entry) => ({
          kind: 'notification',
          method: entry.method,
          params: entry.params
        }))
      : []
    const unclaimed = this.unrouted.take(sessionId)
    return buffered.length > 0 ? buffered.concat(unclaimed) : unclaimed
  }

  unregister(sessionId: string, lease: AcpSharedServerLease): void {
    if (this.sessions.get(sessionId) === lease) {
      this.sessions.delete(sessionId)
    }
  }

  reserveClosing(sessionId: string, lease: AcpSharedServerLease): boolean {
    if (sessionId.length === 0) {
      return false
    }
    const existing = this.sessions.get(sessionId)
    if (existing && existing !== lease) {
      return false
    }
    const reserved = this.closingReservations.get(sessionId)
    if (reserved && reserved !== lease) {
      return false
    }
    this.closingReservations.set(sessionId, lease)
    return true
  }

  releaseClosing(sessionId: string, lease: AcpSharedServerLease): void {
    if (this.closingReservations.get(sessionId) === lease) {
      this.closingReservations.delete(sessionId)
    }
  }

  enqueueSettlement(sessionId: string, run: () => void): boolean {
    if (this.sessions.has(sessionId) || !this.holdUnclaimed(sessionId)) {
      return false
    }
    this.unrouted.hold(sessionId, { kind: 'settlement', run, seq: this.currentSeq() })
    return true
  }

  routeNotification(method: string, params: unknown): void {
    this.onNotification?.(params)
    const sessionId = extractSessionId(params)
    if (!sessionId) {
      return
    }
    const lease = this.sessions.get(sessionId)
    if (lease) {
      lease.deliverNotification(method, params)
      return
    }
    if (this.holdUnclaimed(sessionId)) {
      this.unrouted.hold(sessionId, {
        kind: 'notification',
        method,
        params,
        seq: this.currentSeq()
      })
      return
    }
    if (this.inFlightSessionCreates > 0) {
      let queue = this.earlyBySession.get(sessionId)
      if (!queue) {
        if (this.earlyBySession.size >= MAX_EARLY_SESSIONS) {
          const oldest = this.earlyBySession.keys().next().value
          if (oldest !== undefined) {
            this.earlyBySession.delete(oldest)
          }
        }
        queue = []
        this.earlyBySession.set(sessionId, queue)
      }
      if (queue.length >= MAX_EARLY_NOTIFICATIONS_PER_SESSION) {
        queue.shift()
      }
      queue.push({ method, params })
    }
  }

  routeRequest(method: string, params: unknown, context: AcpRequestContext): unknown {
    const sessionId = extractSessionId(params)
    const lease = sessionId ? this.sessions.get(sessionId) : undefined
    if (lease) {
      return lease.handleRequest(method, params, context)
    }
    if (sessionId && this.holdUnclaimed(sessionId)) {
      return new Promise((resolve, reject) => {
        this.unrouted.hold(sessionId, {
          kind: 'request',
          method,
          params,
          context,
          resolve,
          reject,
          seq: this.currentSeq()
        })
      })
    }
    if (method === 'session/request_permission') {
      return { outcome: { outcome: 'cancelled' } }
    }
    throw new AcpRpcError(-32601, `Unknown ACP client method: ${method}`)
  }

  clear(): void {
    this.sessions.clear()
    this.closingReservations.clear()
    this.earlyBySession.clear()
    this.unrouted.clear()
    this.inFlightSessionCreates = 0
  }
}

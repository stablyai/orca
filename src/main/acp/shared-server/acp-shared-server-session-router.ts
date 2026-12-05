// Routes incoming ACP notifications and server requests on a shared server to the owning lease by sessionId.
import { AcpRpcError } from '../transport/acp-errors'
import type { AcpRequestContext } from '../transport/acp-json-rpc-peer'
import type { AcpSharedServerLease } from './acp-shared-server-lease'

const MAX_EARLY_NOTIFICATIONS_PER_SESSION = 64
const MAX_EARLY_SESSIONS = 16

function extractSessionId(params: unknown): string | null {
  if (typeof params !== 'object' || params === null || !('sessionId' in params)) {
    return null
  }
  return typeof params.sessionId === 'string' && params.sessionId.length > 0
    ? params.sessionId
    : null
}

type RouterFallback = {
  onNotification?: (sessionId: string, method: string, params: unknown) => boolean
  onRequest?: (
    sessionId: string,
    method: string,
    params: unknown,
    context: AcpRequestContext
  ) => Promise<unknown> | undefined
  observeNotification?: (method: string, params: unknown) => void
}

export class AcpSharedServerSessionRouter {
  private readonly sessions = new Map<string, AcpSharedServerLease>()
  private readonly closingReservations = new Map<string, AcpSharedServerLease>()
  private readonly earlyBySession = new Map<string, { method: string; params: unknown }[]>()
  private inFlightSessionCreates = 0
  private fallback?: RouterFallback

  setFallback(fallback: RouterFallback): void {
    this.fallback = fallback
  }

  beginSessionCreate(): void {
    this.inFlightSessionCreates += 1
  }

  endSessionCreate(): void {
    this.inFlightSessionCreates = Math.max(0, this.inFlightSessionCreates - 1)
    if (this.inFlightSessionCreates === 0) {
      this.earlyBySession.clear()
    }
  }

  register(sessionId: string, lease: AcpSharedServerLease): { method: string; params: unknown }[] {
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
    const buffered = this.earlyBySession.get(sessionId)
    if (!buffered) {
      return []
    }
    this.earlyBySession.delete(sessionId)
    return buffered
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

  routeNotification(method: string, params: unknown): void {
    this.fallback?.observeNotification?.(method, params)
    const sessionId = extractSessionId(params)
    if (!sessionId) {
      return
    }
    const lease = this.sessions.get(sessionId)
    if (lease) {
      lease.deliverNotification(method, params)
      return
    }
    if (this.fallback?.onNotification?.(sessionId, method, params)) {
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
    if (sessionId) {
      const parked = this.fallback?.onRequest?.(sessionId, method, params, context)
      if (parked !== undefined) {
        return parked
      }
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
    this.inFlightSessionCreates = 0
  }
}

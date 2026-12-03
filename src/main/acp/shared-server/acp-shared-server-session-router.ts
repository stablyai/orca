// Routes incoming ACP notifications and server requests on a shared server to the owning lease by sessionId.
import { AcpRpcError } from '../transport/acp-errors'
import type { AcpRequestContext } from '../transport/acp-json-rpc-peer'
import type { AcpSharedServerLease } from './acp-shared-server-lease'

const MAX_EARLY_NOTIFICATIONS = 64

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
  private readonly earlyNotifications: { sessionId: string; method: string; params: unknown }[] = []
  private inFlightSessionCreates = 0

  beginSessionCreate(): void {
    this.inFlightSessionCreates += 1
  }

  endSessionCreate(): void {
    this.inFlightSessionCreates = Math.max(0, this.inFlightSessionCreates - 1)
    if (this.inFlightSessionCreates === 0) {
      this.earlyNotifications.length = 0
    }
  }

  register(sessionId: string, lease: AcpSharedServerLease): void {
    this.sessions.set(sessionId, lease)
    if (this.earlyNotifications.length === 0) {
      return
    }
    for (let i = 0; i < this.earlyNotifications.length;) {
      const entry = this.earlyNotifications[i]!
      if (entry.sessionId === sessionId) {
        this.earlyNotifications.splice(i, 1)
        lease.deliverNotification(entry.method, entry.params)
      } else {
        i += 1
      }
    }
  }

  unregister(sessionId: string, lease: AcpSharedServerLease): void {
    if (this.sessions.get(sessionId) === lease) {
      this.sessions.delete(sessionId)
    }
  }

  routeNotification(method: string, params: unknown): void {
    const sessionId = extractSessionId(params)
    if (!sessionId) {
      return
    }
    const lease = this.sessions.get(sessionId)
    if (lease) {
      lease.deliverNotification(method, params)
      return
    }
    if (this.inFlightSessionCreates > 0) {
      if (this.earlyNotifications.length >= MAX_EARLY_NOTIFICATIONS) {
        this.earlyNotifications.shift()
      }
      this.earlyNotifications.push({ sessionId, method, params })
    }
  }

  routeRequest(method: string, params: unknown, context: AcpRequestContext): unknown {
    const sessionId = extractSessionId(params)
    const lease = sessionId ? this.sessions.get(sessionId) : undefined
    if (lease) {
      return lease.handleRequest(method, params, context)
    }
    if (method === 'session/request_permission') {
      return { outcome: { outcome: 'cancelled' } }
    }
    throw new AcpRpcError(-32601, `Unknown ACP client method: ${method}`)
  }

  clear(): void {
    this.sessions.clear()
    this.earlyNotifications.length = 0
    this.inFlightSessionCreates = 0
  }
}

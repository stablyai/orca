import type { IncomingMessage, Server as HttpServer } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer } from 'ws'

/** A WebSocket path served by something other than the runtime RPC (e.g. worker tunnels). It owns
 *  the upgrade and its sockets; `authenticated` lifts the per-source pre-auth cap once it trusts
 *  the peer. */
export type WebSocketUpgradeRoute = {
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer, authenticated: () => void): void
  /** The listener is stopping: drop every socket this route holds so the server can close. */
  closeAll(): void
}

const routes = new Map<string, WebSocketUpgradeRoute>()

/** Installs (or with null removes) the route for one exact path. */
export function setWebSocketUpgradeRoute(path: string, route: WebSocketUpgradeRoute | null): void {
  if (route) {
    routes.set(path, route)
  } else {
    routes.delete(path)
  }
}

function pathOf(url: string | undefined): string {
  const text = url ?? '/'
  const query = text.indexOf('?')
  return query === -1 ? text : text.slice(0, query)
}

/** Sends each upgrade to its route, or to the runtime RPC server for every other path. */
export function attachWebSocketUpgradeRouting(
  httpServer: HttpServer,
  wss: WebSocketServer,
  noteAuthenticated: (request: IncomingMessage) => void
): void {
  httpServer.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const route = routes.get(pathOf(request.url))
    if (route) {
      route.upgrade(request, socket, head, () => noteAuthenticated(request))
      return
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request))
  })
}

/** The runtime RPC's server, sharing the HTTP listener with every other upgrade route. */
export function createRoutedWebSocketServer(
  httpServer: HttpServer,
  sourceCap: { noteAuthenticated(socket: IncomingMessage['socket']): void },
  options: { maxPayload: number }
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: options.maxPayload })
  attachWebSocketUpgradeRouting(httpServer, wss, (request) =>
    sourceCap.noteAuthenticated(request.socket)
  )
  return wss
}

/** A stopping listener drops the routes' sockets; nothing to drop when it never listened. */
export function closeWebSocketUpgradeRoutes(httpServer: HttpServer | null): void {
  if (!httpServer) {
    return
  }
  for (const route of routes.values()) {
    route.closeAll()
  }
}

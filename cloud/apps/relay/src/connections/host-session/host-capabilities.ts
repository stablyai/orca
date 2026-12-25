import type WebSocket from 'ws'

// Keyed by socket, not session: a rebind swaps the session's socket, and the
// successor's own advertisement is the only one that describes its decoder.
export class HostCapabilities {
  private readonly bySocket = new WeakMap<WebSocket, ReadonlySet<string>>()

  remember(socket: WebSocket, capabilities: ReadonlySet<string>): void {
    this.bySocket.set(socket, capabilities)
  }

  has(socket: WebSocket | null, capability: string): boolean {
    return socket !== null && this.bySocket.get(socket)?.has(capability) === true
  }
}

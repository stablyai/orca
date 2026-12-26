import type { RuntimeTransportMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import type { RpcTransport } from '../transport'
import { UnixSocketTransport } from '../transports/unix-socket-transport'
import { WebSocketTransport } from '../transports/websocket/ws-transport'

/** The listeners serving this runtime, and the endpoints published for them. */
export class LiveTransports {
  private active: RpcTransport[] = []
  private published: RuntimeTransportMetadata[] = []

  get isServing(): boolean {
    return this.active.length > 0
  }

  get metadata(): RuntimeTransportMetadata[] {
    return this.published
  }

  readonly webSocketEndpoint = (): string | null =>
    this.published.find((transport) => transport.kind === 'websocket')?.endpoint ?? null

  serve(active: RpcTransport[], published: RuntimeTransportMetadata[]): void {
    this.active = active
    this.published = published
  }

  /** Forgets every listener and returns them for the caller to stop. */
  release(): RpcTransport[] {
    const transports = this.active
    this.active = []
    this.published = []
    return transports
  }

  findWebSocket(): { transport: WebSocketTransport; index: number } | null {
    const transport = this.active.find(
      (candidate): candidate is WebSocketTransport => candidate instanceof WebSocketTransport
    )
    return transport ? { transport, index: this.active.indexOf(transport) } : null
  }

  replaceWebSocket(index: number, next: { transport: WebSocketTransport; endpoint: string }): void {
    this.active[index] = next.transport
    const publishedIndex = this.published.findIndex((meta) => meta.kind === 'websocket')
    if (publishedIndex !== -1) {
      this.published[publishedIndex] = { kind: 'websocket', endpoint: next.endpoint }
    }
  }

  dropWebSocket(index: number): void {
    this.active.splice(index, 1)
    const publishedIndex = this.published.findIndex((meta) => meta.kind === 'websocket')
    if (publishedIndex !== -1) {
      this.published.splice(publishedIndex, 1)
    }
  }

  activeLocalJsonStreamCount(): number {
    return this.active.reduce(
      (sum, transport) =>
        sum + (transport instanceof UnixSocketTransport ? transport.activeJsonStreamCount() : 0),
      0
    )
  }
}

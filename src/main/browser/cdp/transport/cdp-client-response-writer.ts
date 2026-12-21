import { WebSocket } from 'ws'
import {
  createWsOutboundBackpressureQueue,
  type WsOutboundBackpressureQueue
} from '../../../../shared/network/websocket/ws-outbound-backpressure-queue'

function envelopeField(payload: unknown, key: string): unknown {
  return typeof payload === 'object' && payload !== null ? Reflect.get(payload, key) : undefined
}

// JSON.stringify throws past V8's max string length; from a debugger event handler that is a main-process crash.
function serializeFrame(payload: unknown): string | null {
  try {
    return JSON.stringify(payload)
  } catch (err) {
    const id = envelopeField(payload, 'id')
    const sessionId = envelopeField(payload, 'sessionId')
    console.warn('[cdp] dropped outbound message that could not be serialized:', {
      id,
      method: envelopeField(payload, 'method'),
      error: err instanceof Error ? err.message : String(err)
    })
    if (typeof id !== 'number') {
      return null
    }
    // A command still needs a reply or the automation client waits until it times out.
    return JSON.stringify({
      id,
      error: { code: -32000, message: 'Response too large to serialize' },
      ...(typeof sessionId === 'string' ? { sessionId } : {})
    })
  }
}

export class CdpClientResponseWriter {
  private readonly responseSessionIdsByClient = new WeakMap<WebSocket, Map<number, string>>()
  private readonly outboundByClient = new WeakMap<
    WebSocket,
    { queue: WsOutboundBackpressureQueue<string>; onClose: () => void }
  >()

  constructor(private readonly getClient: () => WebSocket | null) {}

  send(payload: unknown, client = this.getClient()): void {
    const responsePayload = client ? this.addResponseSessionId(payload, client) : payload
    if (client?.readyState !== WebSocket.OPEN) {
      return
    }
    const frame = serializeFrame(responsePayload)
    if (frame !== null) {
      this.outboundQueue(client).enqueue(frame)
    }
  }

  private outboundQueue(client: WebSocket): WsOutboundBackpressureQueue<string> {
    const existing = this.outboundByClient.get(client)
    if (existing) {
      return existing.queue
    }
    const queue = createWsOutboundBackpressureQueue<string>({
      send: (frame) => client.send(frame),
      byteLengthOf: (frame) => Buffer.byteLength(frame),
      getBufferedAmount: () => client.bufferedAmount,
      isWritable: () => client.readyState === WebSocket.OPEN,
      onOverflow: (evidence) => {
        // The client only sees an abrupt socket close, so name the cap here.
        console.warn('[cdp] outbound queue overflow; terminating automation client:', {
          cap: evidence.cap,
          queuedBytes: evidence.queuedBytes,
          queuedFrames: evidence.queuedFrames,
          maxQueuedBytes: evidence.maxQueuedBytes,
          maxQueuedFrames: evidence.maxQueuedFrames
        })
        client.terminate()
      },
      // Preserve large PDF/screenshot replies on a draining connection; queued bursts stay capped.
      maxFrameBytes: Number.POSITIVE_INFINITY,
      maxDrainFramesPerTurn: 128
    })
    const onClose = (): void => this.forgetClient(client)
    this.outboundByClient.set(client, { queue, onClose })
    client.once('close', onClose)
    return queue
  }

  private addResponseSessionId(payload: unknown, client: WebSocket): unknown {
    if (typeof payload !== 'object' || payload === null) {
      return payload
    }
    const clientId = (payload as { id?: unknown }).id
    if (typeof clientId !== 'number') {
      return payload
    }
    const responseSessionIds = this.responseSessionIdsByClient.get(client)
    const sessionId = responseSessionIds?.get(clientId)
    responseSessionIds?.delete(clientId)
    return sessionId ? { ...payload, sessionId } : payload
  }

  sendResult(clientId: number, result: unknown, client = this.getClient()): void {
    this.send({ id: clientId, result }, client)
  }

  sendError(clientId: number, message: string, client = this.getClient()): void {
    this.send({ id: clientId, error: { code: -32000, message } }, client)
  }

  isActiveClient(client: WebSocket): boolean {
    return this.getClient() === client && client.readyState === WebSocket.OPEN
  }

  recordRequestSessionId(client: WebSocket, clientId: number, msg: { sessionId?: string }): void {
    const responseSessionIds = this.responseSessionIdsByClient.get(client) ?? new Map()
    if (msg.sessionId) {
      responseSessionIds.set(clientId, msg.sessionId)
    } else {
      responseSessionIds.delete(clientId)
    }
    this.responseSessionIdsByClient.set(client, responseSessionIds)
  }

  forgetClient(client: WebSocket): void {
    this.responseSessionIdsByClient.delete(client)
    const outbound = this.outboundByClient.get(client)
    if (outbound) {
      this.outboundByClient.delete(client)
      client.off('close', outbound.onClose)
      outbound.queue.dispose()
    }
  }
}

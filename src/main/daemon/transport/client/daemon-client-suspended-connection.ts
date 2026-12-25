import type { Socket } from 'node:net'
import { randomUUID } from 'node:crypto'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import {
  sameDaemonIdentity,
  sendDaemonHello,
  type DaemonControlCapabilities
} from './daemon-client-hello-handshake'
import { connectDaemonSocket } from './daemon-client-socket-connect'

type OpenConnection = {
  controlSocket: Socket
  streamSocket: Socket
  releaseListeners: (() => void) | null
  identity: DaemonEndpointIdentity
  startKey: Buffer | null
  capabilities: DaemonControlCapabilities | null
}

/** State the daemon keeps per session or client; input is never sent before the daemon was reached again. */
const NOTIFIES_WHILE_SUSPENDED = new Set([
  'detach',
  'pausePty',
  'resize',
  'resumePty',
  'setColorQueryReplyColors',
  'setSessionBackground'
])

/** Refusing these changes nothing in the daemon; any other refusal relies on a close to clean up after it. */
const REFUSABLE_WHILE_SUSPENDED = new Set([
  'getCwd',
  'getForegroundProcess',
  'getSize',
  'getSnapshot',
  'inspectProcess',
  'listSessions',
  'ping',
  'relayAck',
  'relayAcks',
  'relayList',
  'takePendingOutput'
])

const carriesSeedTransfer = (payload: unknown): boolean =>
  payload !== null && typeof payload === 'object' && 'historySeedTransferId' in payload

/** The daemon keeps what this request made until its connection closes. */
export function isTiedToConnection(type: string, payload: unknown): boolean {
  return (
    (type.startsWith('relay') && !REFUSABLE_WHILE_SUSPENDED.has(type)) ||
    type.endsWith('HistorySeedTransfer') ||
    carriesSeedTransfer(payload)
  )
}

export function mayRefuseWhileSuspended(type: string, payload: unknown): boolean {
  return (
    REFUSABLE_WHILE_SUSPENDED.has(type) ||
    (type === 'createOrAttach' && !carriesSeedTransfer(payload))
  )
}

/** A connection its client counts as closed, whose stream runs on until a reconnect resumes or replaces it. */
export class SuspendedDaemonConnection {
  private open = true

  constructor(
    private readonly connection: OpenConnection,
    private readonly onDiscarded: () => void
  ) {
    for (const socket of this.sockets()) {
      socket.on('close', this.discard)
      socket.on('error', this.discard)
    }
  }

  get isOpen(): boolean {
    return this.open
  }

  socketFor(notifyType: string): Socket | null {
    return NOTIFIES_WHILE_SUSPENDED.has(notifyType) ? this.connection.controlSocket : null
  }

  discard = (): void => {
    if (!this.open) {
      return
    }
    this.release()
    this.connection.releaseListeners?.()
    this.sockets().forEach((socket) => socket.destroy())
    this.connection.startKey?.fill(0)
    this.onDiscarded()
  }

  take(): OpenConnection {
    this.release()
    return this.connection
  }

  /** Fails as a new connection would; false when another daemon, or none on this connection, answered. */
  async reachesSameDaemon(
    endpoint: { socketPath: string; token: string; protocolVersion: number },
    remainingMs: () => number,
    ping: (socket: Socket, timeoutMs: number) => Promise<unknown>
  ): Promise<boolean> {
    const socket = await connectDaemonSocket(endpoint.socketPath, remainingMs())
    socket.on('error', () => {})
    try {
      const { identity } = await sendDaemonHello({
        ...endpoint,
        socket,
        role: 'control',
        timeoutMs: remainingMs(),
        clientId: randomUUID()
      })
      return (
        this.open &&
        sameDaemonIdentity(identity, this.connection.identity) &&
        (await ping(this.connection.controlSocket, remainingMs()).then(
          () => this.open,
          () => false
        ))
      )
    } finally {
      socket.destroy()
    }
  }

  private release(): void {
    this.open = false
    for (const socket of this.sockets()) {
      socket.off('close', this.discard)
      socket.off('error', this.discard)
    }
  }

  private sockets(): Socket[] {
    return [this.connection.controlSocket, this.connection.streamSocket]
  }
}

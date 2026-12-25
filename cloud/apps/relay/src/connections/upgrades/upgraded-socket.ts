import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import { RELAY_PROTOCOL_LIMITS } from '@orca-cloud/relay-contract/protocol-limits'
import type { RawData, WebSocketServer } from 'ws'
import type WebSocket from 'ws'
import type { RelayObservability } from '../../observability/relay-observability.js'
import type { RelayConnectionUpgrade } from '../relay-connection-ledger.js'
import { closeRelayWebSocket } from '../relay-websocket-close.js'
import type { UpgradeAdmission } from './upgrade-admission.js'
import type { UpgradeRequest } from './upgrade-request.js'

function noDelay(socket: WebSocket): void {
  const transport = (socket as WebSocket & { _socket?: { setNoDelay: (enabled: boolean) => void } })
    ._socket
  transport?.setNoDelay(true)
}

// Handle ws receiver errors or they crash the process; ws already closes the socket.
function guardSocketErrors(socket: WebSocket, kind: string): void {
  socket.on('error', (error) => {
    console.warn(`[orca-relay] ${kind} socket error: ${error.message}`)
  })
}

// `release` is already on the socket's close; the opened WebSocket takes over what it holds.
export function openUpgrade(
  server: WebSocketServer,
  { request, socket, head }: UpgradeRequest,
  input: {
    kind: string
    admission: UpgradeAdmission
    connection: RelayConnectionUpgrade | null
    release: () => void
  },
  onOpen: (webSocket: WebSocket) => void
): void {
  try {
    server.handleUpgrade(request, socket, head, (webSocket) => {
      socket.off('close', input.release)
      input.admission.track(webSocket, input.connection)
      guardSocketErrors(webSocket, input.kind)
      noDelay(webSocket)
      onOpen(webSocket)
    })
  } catch {
    socket.off('close', input.release)
    input.release()
    socket.destroy()
  }
}

export function closeUnavailable(socket: WebSocket, failure: string, error: unknown): void {
  console.warn(`[orca-relay] ${failure}`, error instanceof Error ? error.message : '')
  closeRelayWebSocket(socket, RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'relay temporarily unavailable')
}

export function awaitFirstFrame(
  { admission, observability }: { admission: UpgradeAdmission; observability: RelayObservability },
  socket: WebSocket,
  source: string,
  callback: (raw: RawData) => Promise<void>
): void {
  let finished = false
  const timer = setTimeout(() => {
    if (finished) {
      return
    }
    finished = true
    admission.settle(source)
    observability.recordAuth(false)
    closeRelayWebSocket(socket, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'first frame timeout')
  }, RELAY_PROTOCOL_LIMITS.firstFrameDeadlineMs)
  socket.once('message', (raw, binary) => {
    if (finished) {
      return
    }
    finished = true
    clearTimeout(timer)
    admission.settle(source)
    if (binary) {
      observability.recordAuth(false)
      closeRelayWebSocket(
        socket,
        RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL,
        'first frame must be text'
      )
      return
    }
    void callback(raw).catch((error: unknown) =>
      closeUnavailable(socket, 'first frame handler failed', error)
    )
  })
  socket.once('close', () => {
    if (!finished) {
      finished = true
      clearTimeout(timer)
      admission.settle(source)
    }
  })
}

export function firstPayload(raw: RawData, expectedType: string): unknown {
  try {
    const parsed = JSON.parse(raw.toString()) as Record<string, unknown>
    if (parsed.type !== expectedType) {
      return null
    }
    const { type: _type, ...rest } = parsed
    return rest
  } catch {
    return null
  }
}

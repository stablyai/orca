import {
  decodeEarlyE2eeHeader,
  HostDataAuthSchema,
  MAX_EARLY_E2EE_HEADER_BYTES,
  RELAY_HOST_DATA_ATTACHED_HEADER,
  RELAY_HOST_DATA_E2EE_READY_FORWARDED_HEADER,
  RELAY_HOST_DATA_E2EE_READY_HEADER,
  RELAY_HOST_DATA_GENERATION_HEADER,
  RELAY_HOST_DATA_TICKET_HEADER
} from '@orca-cloud/relay-contract/control-messages'
import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import type { IncomingMessage } from 'node:http'
import type { WebSocketServer } from 'ws'
import type WebSocket from 'ws'
import type { RelayObservability } from '../../observability/relay-observability.js'
import type { HostSessionRegistry } from '../host-session-registry.js'
import type { RelayConnectionLedger } from '../relay-connection-ledger.js'
import { closeRelayWebSocket } from '../relay-websocket-close.js'
import type { UpgradeAdmission } from './upgrade-admission.js'
import {
  decodePathSegment,
  firstHeader,
  rejectUpgrade,
  type UpgradeRequest
} from './upgrade-request.js'
import { awaitFirstFrame, closeUnavailable, firstPayload, openUpgrade } from './upgraded-socket.js'

type HostDataUpgradeDependencies = {
  sessions: HostSessionRegistry
  connectionLedger: RelayConnectionLedger | null
  admission: UpgradeAdmission
  observability: RelayObservability
}

// Returns a map from request to the extra headers its upgrade response carries.
export function hostDataResponseHeaders(
  server: WebSocketServer
): WeakMap<IncomingMessage, string[]> {
  const responseHeaders = new WeakMap<IncomingMessage, string[]>()
  server.on('headers', (headers, request) => {
    const extra = responseHeaders.get(request)
    if (extra) {
      headers.push(...extra)
    }
  })
  return responseHeaders
}

export function handleHostDataUpgrade(
  dependencies: HostDataUpgradeDependencies,
  server: WebSocketServer,
  responseHeaders: WeakMap<IncomingMessage, string[]>,
  upgrade: UpgradeRequest,
  connSegment: string
): void {
  const { sessions, connectionLedger, admission, observability } = dependencies
  const { request, socket, source } = upgrade
  const connId = decodePathSegment(connSegment)
  if (!connId || connId.length > 128) {
    rejectUpgrade(socket, 429, 'Too Many Requests')
    return
  }
  const connection = connectionLedger?.tryReserveHostData(connId) ?? null
  if (connectionLedger && !connection) {
    rejectUpgrade(socket, 503, 'Service Unavailable')
    return
  }
  if (!admission.admit(source)) {
    connection?.release()
    rejectUpgrade(socket, 429, 'Too Many Requests')
    return
  }
  const release = (): void => {
    admission.settle(source)
    connection?.release()
  }
  socket.once('close', release)
  const early = readEarlyHostData(sessions, request, connId)
  if (early?.attach) {
    responseHeaders.set(request, [
      `${RELAY_HOST_DATA_ATTACHED_HEADER}: 1`,
      ...(early.attach.e2eeReady === null
        ? []
        : [`${RELAY_HOST_DATA_E2EE_READY_FORWARDED_HEADER}: 1`])
    ])
  }
  const refuse = (webSocket: WebSocket): void => {
    observability.recordAuth(false)
    closeRelayWebSocket(webSocket, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host data auth')
  }
  openUpgrade(
    server,
    upgrade,
    { kind: 'host-data', admission, connection, release },
    (webSocket) => {
      if (early === null) {
        awaitFirstFrame(dependencies, webSocket, source, async (raw) => {
          const auth = HostDataAuthSchema.safeParse(firstPayload(raw, 'host-data-auth'))
          if (!auth.success) {
            refuse(webSocket)
            return
          }
          const { connTicket, generation } = auth.data
          if (await sessions.acceptHostData(webSocket, connId, connTicket, generation)) {
            connection?.commitHostData()
          }
        })
        return
      }
      admission.settle(source)
      if (!early.attach) {
        refuse(webSocket)
        return
      }
      const { connTicket, generation, e2eeReady } = early.attach
      void sessions
        .acceptHostData(webSocket, connId, connTicket, generation, e2eeReady, true)
        .then((accepted) => {
          if (accepted) {
            connection?.commitHostData()
          }
        })
        .catch((error: unknown) =>
          closeUnavailable(webSocket, 'early host data auth failed', error)
        )
    }
  )
}

// Null when the host sent no early auth headers; `attach` is null when it did and they are refused.
function readEarlyHostData(
  sessions: HostSessionRegistry,
  request: IncomingMessage,
  connId: string
): {
  attach: { connTicket: string; generation: number; e2eeReady: string | null } | null
} | null {
  const ticketHeader = firstHeader(request.headers[RELAY_HOST_DATA_TICKET_HEADER])
  const generationHeader = firstHeader(request.headers[RELAY_HOST_DATA_GENERATION_HEADER])
  if (ticketHeader === undefined || generationHeader === undefined) {
    return null
  }
  const auth = HostDataAuthSchema.safeParse({
    v: 1,
    connTicket: ticketHeader,
    generation: /^\d+$/.test(generationHeader) ? Number(generationHeader) : Number.NaN
  })
  if (!auth.success) {
    return { attach: null }
  }
  const { connTicket, generation } = auth.data
  const e2eeReady = decodeEarlyE2eeHeader(
    firstHeader(request.headers[RELAY_HOST_DATA_E2EE_READY_HEADER]),
    MAX_EARLY_E2EE_HEADER_BYTES
  )
  const check = sessions.canAttachHostDataEarly(connId, connTicket, generation, e2eeReady)
  return {
    attach: check.ok
      ? { connTicket, generation, e2eeReady: check.forwardE2eeReady ? e2eeReady : null }
      : null
  }
}

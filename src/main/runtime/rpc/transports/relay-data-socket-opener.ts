import type { IncomingMessage } from 'node:http'
import type WebSocket from 'ws'
import type { RawData } from 'ws'
import {
  RELAY_HOST_DATA_ATTACHED_HEADER,
  RELAY_HOST_DATA_E2EE_READY_FORWARDED_HEADER,
  RELAY_HOST_DATA_E2EE_READY_HEADER,
  RELAY_HOST_DATA_GENERATION_HEADER,
  RELAY_HOST_DATA_TICKET_HEADER
} from '../../../../shared/remote-runtime/relay/mobile-relay-phone-protocol'
import type { PreparedEarlyRelayE2EE } from '../mobile/mobile-socket-wiring'

export type RelayMessagePayload = string | Uint8Array<ArrayBufferLike>

export function buildRelayDataUpgradeHeaders(args: {
  connTicket: string
  generation: number
  preparedEarlyE2EE: PreparedEarlyRelayE2EE | null
}): Record<string, string> {
  return {
    [RELAY_HOST_DATA_TICKET_HEADER]: args.connTicket,
    [RELAY_HOST_DATA_GENERATION_HEADER]: String(args.generation),
    ...(args.preparedEarlyE2EE
      ? {
          [RELAY_HOST_DATA_E2EE_READY_HEADER]: Buffer.from(
            args.preparedEarlyE2EE.readyJson,
            'utf8'
          ).toString('base64url')
        }
      : {})
  }
}

export function attachRelayDataSocketLifecycle(args: {
  socket: WebSocket
  connId: string
  connTicket: string
  generation: number
  attachDeadlineMs: number
  preparedEarlyE2EE: PreparedEarlyRelayE2EE | null
  isStopped: () => boolean
  registerDetach: (detach: () => void) => void
  onFinalize: () => void
  onQuarantine: () => void
  onDialSettled?: (openedAfterMs: number | null, attached: boolean) => void
  onMessage: (message: RelayMessagePayload, reply: (response: string) => void) => void
}): Promise<void> {
  const { socket, preparedEarlyE2EE } = args
  return new Promise<void>((resolve, reject) => {
    let opened = false
    let attached = false
    let attachedByUpgrade = false
    let earlyE2eeAttached = false
    let finalized = false
    const dialStartedAt = Date.now()
    let openedAfterMs: number | null = null
    const deadline = setTimeout(() => {
      socket.terminate()
      finalize()
      args.onQuarantine()
      if (!opened) {
        reject(new Error('relay_host_data_attach_timeout'))
      }
    }, args.attachDeadlineMs)
    const finalize = (): void => {
      if (finalized) {
        return
      }
      finalized = true
      clearTimeout(deadline)
      if (!attached) {
        args.onDialSettled?.(openedAfterMs, false)
      }
      args.onFinalize()
    }
    const onUpgrade = (response: IncomingMessage): void => {
      if (args.isStopped() || finalized) {
        return
      }
      if (response.headers[RELAY_HOST_DATA_ATTACHED_HEADER] === '1') {
        attachedByUpgrade = true
        if (
          preparedEarlyE2EE &&
          response.headers[RELAY_HOST_DATA_E2EE_READY_FORWARDED_HEADER] === '1'
        ) {
          earlyE2eeAttached = true
          preparedEarlyE2EE.attach(socket)
        }
      }
    }
    const onMessage = (raw: RawData, isBinary: boolean): void => {
      if (args.isStopped() || finalized) {
        return
      }
      const message: RelayMessagePayload = isBinary
        ? Buffer.isBuffer(raw)
          ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
          : Array.isArray(raw)
            ? Buffer.concat(raw)
            : new Uint8Array(raw)
        : raw.toString()
      if (!attached) {
        attached = true
        clearTimeout(deadline)
        args.onDialSettled?.(openedAfterMs, true)
        // If a proxy stripped 101 response headers, an encrypted first frame (not plaintext JSON `{...}`) still proves early e2ee_ready was forwarded.
        if (
          preparedEarlyE2EE &&
          !earlyE2eeAttached &&
          (typeof message !== 'string' || !message.trimStart().startsWith('{'))
        ) {
          earlyE2eeAttached = true
          preparedEarlyE2EE.attach(socket)
        }
      }
      args.onMessage(message, (response) => {
        if (!args.isStopped() && !finalized && socket.readyState === socket.OPEN) {
          socket.send(response)
        }
      })
    }
    const onOpen = (): void => {
      opened = true
      openedAfterMs = Date.now() - dialStartedAt
      enableTcpNoDelay(socket)
      if (!attachedByUpgrade) {
        socket.send(
          JSON.stringify({
            type: 'host-data-auth',
            v: 1,
            connTicket: args.connTicket,
            generation: args.generation
          })
        )
      }
      resolve()
    }
    const onError = (error: Error): void => {
      if (!opened) {
        finalize()
        reject(error)
      }
    }
    args.registerDetach(() => {
      finalized = true
      socket.off('upgrade', onUpgrade)
      socket.off('message', onMessage)
      socket.off('open', onOpen)
      socket.off('error', onError)
      socket.off('close', finalize)
    })
    socket.once('upgrade', onUpgrade)
    socket.on('message', onMessage)
    socket.once('open', onOpen)
    socket.once('error', onError)
    socket.once('close', finalize)
  })
}

function enableTcpNoDelay(socket: WebSocket): void {
  if (!('_socket' in socket)) {
    return
  }
  const underlying: unknown = socket._socket
  if (
    typeof underlying === 'object' &&
    underlying !== null &&
    'setNoDelay' in underlying &&
    typeof underlying.setNoDelay === 'function'
  ) {
    underlying.setNoDelay(true)
  }
}

import { isInventorySessionExit } from '../../protocol/inventory-session-exit-frame'
import type { Socket } from 'node:net'
import { StringDecoder } from 'node:string_decoder'
import { createNdjsonParser } from '../../../../shared/json-stream/main-process-ndjson-framer'
import {
  BINARY_STREAM_FRAMING,
  createBinaryStreamFrameReader,
  type DaemonStreamFraming
} from '../framing/daemon-stream-binary-framing'
import {
  attachTurnBoundedSocketReader,
  type TurnBoundedSocketReader
} from '../framing/daemon-stream-ingest-turn-bound'
import type { DaemonEvent } from '../../protocol/daemon-stream-events'
import type { InventorySessionExit, RpcResponse } from '../../protocol/daemon-rpc-contract'
import type { DaemonClientListeners } from './daemon-client-listener-registry'
import type { DaemonPendingRequests } from './daemon-client-pending-requests'

type ControlFrame = RpcResponse | InventorySessionExit

export function handleControlFrame(
  pending: DaemonPendingRequests,
  listeners: DaemonClientListeners<(event: unknown) => void>
): (frame: ControlFrame) => void {
  return (frame) => {
    if (isInventorySessionExit(frame)) {
      listeners.eachIsolated((listener) => listener(frame))
    } else {
      pending.settle(frame)
    }
  }
}

export function attachControlResponseReader(
  socket: Socket,
  onResponse: (response: ControlFrame) => void,
  remainder: Buffer = Buffer.alloc(0)
): () => void {
  // Preserve multibyte UTF-8 sequences split across socket chunks.
  const decoder = new StringDecoder('utf8')
  const parser = createNdjsonParser(
    (msg) => {
      if (msg && typeof msg === 'object' && 'type' in msg && msg.type === 'inventorySessionExit') {
        if (isInventorySessionExit(msg)) {
          onResponse(msg)
        } else {
          socket.destroy()
        }
        return
      }
      onResponse(msg as RpcResponse)
    },
    () => {}
  )

  const onData = (chunk: Buffer) => parser.feed(decoder.write(chunk))
  socket.on('data', onData)
  onData(remainder)
  socket.resume()
  return () => socket.off('data', onData)
}

export type StreamEventReaderFraming = {
  streamFraming: DaemonStreamFraming
  /** Stream bytes the hello reader already received past its line. */
  remainder: Buffer
}

export function attachStreamEventReader(
  socket: Socket,
  { streamFraming, remainder }: StreamEventReaderFraming,
  onEvent: (event: DaemonEvent) => void
): TurnBoundedSocketReader {
  if (streamFraming === BINARY_STREAM_FRAMING) {
    const reader = createBinaryStreamFrameReader(onEvent, (error) => socket.destroy(error))
    return attachTurnBoundedSocketReader(socket, (chunk) => reader.feed(chunk), remainder)
  }
  // PTY output can split multibyte UTF-8 sequences across socket chunks.
  const decoder = new StringDecoder('utf8')
  const parser = createNdjsonParser(
    (msg) => {
      const event = msg as DaemonEvent
      if (event.type === 'event') {
        onEvent(event)
      }
    },
    () => {}
  )
  return attachTurnBoundedSocketReader(
    socket,
    (chunk) => parser.feed(decoder.write(chunk)),
    remainder
  )
}

import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import type WebSocket from 'ws'
import type { RawData } from 'ws'

// The frame's fields without its type, or null when it is not an `expectedType` JSON frame.
export function framePayload(raw: RawData, expectedType: string): unknown {
  if (typeof raw !== 'string' && !Buffer.isBuffer(raw)) {
    return null
  }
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

export function sendFrame(socket: WebSocket, type: string, message: object): void {
  socket.send(JSON.stringify({ type, ...message }))
}

export function readControlFrame(
  socket: WebSocket,
  timeoutMs: number,
  timeoutReason: string,
  receive: (raw: RawData, isBinary: boolean) => void,
  ended?: (how: 'timeout' | 'closed') => void
): void {
  if (socket.readyState !== socket.OPEN) {
    ended?.('closed')
    return
  }
  const timer = setTimeout(() => {
    finish()
    ended?.('timeout')
    socket.close(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, timeoutReason)
  }, timeoutMs)
  function finish(): void {
    clearTimeout(timer)
    socket.off('message', onMessage)
    socket.off('close', onClose)
  }
  function onClose(): void {
    finish()
    ended?.('closed')
  }
  function onMessage(raw: RawData, isBinary: boolean): void {
    finish()
    receive(raw, isBinary)
  }
  socket.once('message', onMessage)
  socket.once('close', onClose)
}

// Dependency failure must cost one handshake/command, not crash the cell and erase draining state. Contract close 4429 retries this endpoint.
export function guardSessionTask(
  task: () => Promise<void>,
  socket: WebSocket | null,
  context: string
): void {
  void (async () => task())()
    .catch((error: unknown) => {
      const message = (error instanceof Error ? error.message : 'unknown')
        // Untruncated, unlike peer-supplied close reasons: this is the
        // primary diagnostic for the next rejection class.
        .replace(/[^\x20-\x7e]/g, '')
      console.warn(`[orca-relay] ${context} failed: ${message}`)
      socket?.close(RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'relay temporarily unavailable')
    })
    // Terminal: a throw in the handler above must not itself crash the process.
    .catch(() => {})
}

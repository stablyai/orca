import type { WebSocket } from 'ws'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'

const BUSY_BYTES = 64 * 1024
const POLL_MS = 25

/** Waits for what the socket already holds to leave, so other replies go between a long list's parts. */
export async function waitForOutboundRoom(
  ws: Pick<WebSocket, 'bufferedAmount' | 'readyState' | 'OPEN'>
): Promise<void> {
  await yieldToEventLoop()
  while (ws.readyState === ws.OPEN && ws.bufferedAmount > BUSY_BYTES) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
}

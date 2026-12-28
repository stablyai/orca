import type { WebSocket } from 'ws'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'

const BUSY_BYTES = 64 * 1024
const POLL_MS = 25

/** Waits for what the socket already holds to leave, so other replies go between a long
 *  list's parts. Returns early once the parts are no longer `wanted`: a stream can end before its socket. */
export async function waitForOutboundRoom(
  ws: Pick<WebSocket, 'bufferedAmount' | 'readyState' | 'OPEN'>,
  wanted: () => boolean
): Promise<void> {
  await yieldToEventLoop()
  while (wanted() && ws.readyState === ws.OPEN && ws.bufferedAmount > BUSY_BYTES) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
}

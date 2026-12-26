import type { Socket } from 'node:net'
import { encodeNdjson } from '../../../shared/json-stream/main-process-ndjson-framer'

/** The refusal a client retries: it reconnects and says hello again. */
export function retryableHelloRefusal(): string {
  return encodeNdjson({
    type: 'hello',
    ok: false,
    error: 'Daemon temporarily unavailable; reconnect',
    retryable: true
  })
}

/** Answers a hello once its fence settles: accepted when it admits the client, else turned away. */
export function answerAfterFence(
  socket: Socket,
  fence: Promise<boolean>,
  accept: () => void
): void {
  void fence.then((admitted) => {
    if (socket.destroyed) {
      return
    }
    if (admitted) {
      accept()
    } else {
      socket.end(retryableHelloRefusal())
    }
  })
}

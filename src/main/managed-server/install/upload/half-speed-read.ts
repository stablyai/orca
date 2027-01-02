import { createReadStream } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

export const HALF_SPEED_CHUNK_BYTES = 64 * 1024

/** Waits as long as each chunk took to leave, so terminals sharing the connection keep about half of it. */
export async function* halfSpeed(path: string): AsyncGenerator<Buffer> {
  let askedAt = 0
  for await (const chunk of createReadStream(path, { highWaterMark: HALF_SPEED_CHUNK_BYTES })) {
    if (askedAt) {
      await delay(Math.min(1_000, performance.now() - askedAt))
    }
    askedAt = performance.now()
    yield chunk
  }
}

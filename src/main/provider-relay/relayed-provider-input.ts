import {
  RELAY_WRITE_CHUNK_CHARS,
  type RelayGuidePair,
  type RelayGuideWrite
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { Writable } from 'node:stream'

export type RelayState = 'attaching' | 'attached' | 'reattaching' | 'detached' | 'exited'

/** The daemon's refusal of input past its queue cap. */
const RELAY_INPUT_FULL = 'Relay input is full'

const FIRST_RETRY_MS = 50
const MAX_RETRY_MS = 2_000

/** Refused input is offered again after a wait that doubles, up to 2 s, while the agent isn't reading. */
class RelayInputBackoff {
  private nextMs = FIRST_RETRY_MS

  wait(): Promise<void> {
    const ms = this.nextMs
    this.nextMs = Math.min(ms * 2, MAX_RETRY_MS)
    return new Promise((resolve) => setTimeout(resolve, ms))
  }
}

/** What a relayed child's input needs of it: its state, its attach in flight, and the daemon write. */
type RelayedInputTarget = {
  state: () => RelayState
  ready: () => Promise<unknown>
  reattached: () => Promise<void>
  write: (data: string, guide?: RelayGuideWrite) => Promise<unknown>
}

/** Writes once attached; a full queue backs off, an attach in flight is waited on, never spun on. */
async function sendRelayedInput(
  target: RelayedInputTarget,
  data: string,
  guide?: RelayGuideWrite
): Promise<void> {
  const backoff = new RelayInputBackoff()
  for (;;) {
    const state = target.state()
    if (guide && state !== 'attached') {
      throw new Error('Guide attachment changed')
    }
    if (state === 'detached') {
      return
    }
    if (state === 'exited') {
      throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })
    }
    try {
      await (guide ? target.write(data, guide) : target.write(data))
      return
    } catch (error) {
      if (error instanceof Error && error.message.includes(RELAY_INPUT_FULL)) {
        await backoff.wait()
        continue
      }
      if (state === 'reattaching' || state === 'attaching') {
        const waiting = target.reattached()
        await Promise.all([target.ready().catch(() => {}), waiting])
        // Settled but still not attached (an exit parked behind held output): fail, never spin.
        if (target.state() === 'attached' || target.reattached() !== waiting) {
          continue
        }
      }
      throw error
    }
  }
}

/** A write's stdin chunks, read now and sent after `after` in the daemon's slices (it joins a
 *  surrogate pair split between them). */
function sendRelayedChunks(
  chunks: unknown[],
  after: Promise<void>,
  send: (slice: string) => Promise<void>
): Promise<void> {
  const data = chunks
    .map((chunk) => (Buffer.isBuffer(chunk) ? chunk.toString() : String(chunk)))
    .join('')
  return after.then(async () => {
    for (let at = 0; at < data.length; at += RELAY_WRITE_CHUNK_CHARS) {
      await send(data.slice(at, at + RELAY_WRITE_CHUNK_CHARS))
    }
  })
}

export class RelayedProviderInput extends Writable {
  settled: Promise<void> = Promise.resolve()

  private guides?: WeakMap<
    Buffer,
    { pair: RelayGuidePair; attachment: string; refused: () => void }
  >

  writeGuide(
    line: string,
    pair: RelayGuidePair,
    attachment: string,
    refused: () => void,
    callback: (error?: Error | null) => void
  ): boolean {
    const chunk = Buffer.from(line)
    this.guides ??= new WeakMap()
    this.guides.set(chunk, { pair, attachment, refused })
    return this.write(chunk, callback)
  }

  constructor(target: RelayedInputTarget, close: () => Promise<void>) {
    const input = (chunks: unknown[], callback: (error?: Error | null) => void): void => {
      let sent = this.settled
      let from = 0
      const ordinary = (to: number) => {
        if (to > from) {
          sent = sendRelayedChunks(
            from === 0 && to === chunks.length ? chunks : chunks.slice(from, to),
            sent,
            (slice) => sendRelayedInput(target, slice)
          )
        }
      }
      if (this.guides) {
        for (const [index, chunk] of chunks.entries()) {
          const guide = Buffer.isBuffer(chunk) ? this.guides.get(chunk) : undefined
          if (!guide) {
            continue
          }
          ordinary(index)
          let first = true
          sent = sendRelayedChunks([chunk], sent, async (slice) => {
            await sendRelayedInput(target, slice, {
              guidePair: first ? guide.pair : undefined,
              guideAttachment: guide.attachment
            })
            first = false
          }).catch((error: unknown) => {
            // Only a rejected first slice proves the stream still ends on a frame boundary.
            if (
              first &&
              error instanceof Error &&
              (error.message === 'Stale guide request' ||
                error.message === 'Guide attachment changed')
            ) {
              guide.refused()
              return
            }
            throw error
          })
          from = index + 1
        }
      }
      ordinary(chunks.length)
      this.settled = sent.catch(() => {})
      sent.then(
        () => callback(),
        (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)))
      )
    }
    super({
      decodeStrings: false,
      write: (chunk: unknown, _encoding, callback) => input([chunk], callback),
      writev: (chunks, callback) =>
        input(
          chunks.map((entry) => entry.chunk),
          callback
        ),
      final: (callback) => {
        void close().finally(() => callback())
      }
    })
  }
}

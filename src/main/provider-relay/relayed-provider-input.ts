import { Writable } from 'node:stream'
import { RELAY_WRITE_CHUNK_CHARS } from '../daemon/protocol/daemon-provider-relay-protocol'
import {
  DaemonConnectionLostError,
  DaemonRequestNotWrittenError,
  DaemonRequestTimeoutError
} from '../daemon/protocol/daemon-errors'
import { readProviderRelayErrorCode } from '../daemon/protocol/provider-relay-error'

export type RelayState = 'attaching' | 'attached' | 'reattaching' | 'detached' | 'exited'

const FIRST_RETRY_MS = 50
const MAX_RETRY_MS = 2_000

/** A hand-off waits this long, from when it was sent, for a write the daemon hasn't answered: quit has its own deadline. */
const HAND_OFF_WRITE_MS = 10_000

/** Ends writes the daemon hasn't answered once a hand-off starts; until then they wait for its reply. */
export class RelayedHandOffWrites {
  private started = false
  private readonly unanswered = new Set<() => void>()

  async send<T>(write: () => Promise<T>): Promise<T> {
    const sentAt = performance.now()
    const late = Promise.withResolvers<never>()
    let timer: NodeJS.Timeout | undefined
    const limit = (): void => {
      timer ??= setTimeout(
        () => late.reject(new DaemonRequestTimeoutError('Relay write unanswered at hand-off')),
        Math.max(0, HAND_OFF_WRITE_MS - (performance.now() - sentAt))
      )
    }
    this.unanswered.add(limit)
    if (this.started) {
      limit()
    }
    try {
      return await Promise.race([write(), late.promise])
    } finally {
      clearTimeout(timer)
      this.unanswered.delete(limit)
    }
  }

  start(): void {
    this.started = true
    for (const limit of this.unanswered) {
      limit()
    }
  }
}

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
  write: (data: string) => Promise<unknown>
}

/** Its reply never came, so the daemon may have written the line: sending it again could repeat it. */
function mayHaveBeenWritten(error: unknown): boolean {
  return (
    error instanceof DaemonRequestTimeoutError ||
    (error instanceof DaemonConnectionLostError && !(error instanceof DaemonRequestNotWrittenError))
  )
}

/** Writes once attached; a full queue backs off, an attach in flight is waited on, never spun on. */
async function sendRelayedInput(target: RelayedInputTarget, data: string): Promise<void> {
  const backoff = new RelayInputBackoff()
  for (;;) {
    const state = target.state()
    if (state === 'detached') {
      return
    }
    if (state === 'exited') {
      throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })
    }
    try {
      await target.write(data)
      return
    } catch (error) {
      if (readProviderRelayErrorCode(error) === 'relay_input_full') {
        await backoff.wait()
        continue
      }
      if (mayHaveBeenWritten(error)) {
        throw error
      }
      const waiting = target.reattached()
      if (state === 'reattaching' || state === 'attaching') {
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

  constructor(target: RelayedInputTarget, close: () => Promise<void>) {
    const input = (chunks: unknown[], callback: (error?: Error | null) => void): void => {
      const sent = sendRelayedChunks(chunks, this.settled, (slice) =>
        sendRelayedInput(target, slice)
      )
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

import { Writable } from 'node:stream'
import { RELAY_WRITE_CHUNK_CHARS } from '../daemon/protocol/daemon-provider-relay-protocol'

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
  write: (data: string) => Promise<unknown>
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
      if (error instanceof Error && error.message.includes(RELAY_INPUT_FULL)) {
        await backoff.wait()
        continue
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

type ImmediateControl = { check: () => void; sent?: Promise<void> }

export class RelayedProviderInput extends Writable {
  settled: Promise<void> = Promise.resolve()

  private immediate?: ImmediateControl

  /** One small control line. Never queue it behind prior writes, reconnect, or retry it on backpressure. */
  async writeControlNow(check: () => void, dispatch: () => Promise<void>): Promise<void> {
    if (
      !this.writable ||
      this.writableLength ||
      this.writableCorked ||
      this.immediate ||
      this.target.state() !== 'attached'
    ) {
      throw new Error('Relay input is not ready for immediate control')
    }
    const control: ImmediateControl = { check }
    this.immediate = control
    let answer: Promise<void>
    try {
      answer = dispatch()
    } finally {
      this.immediate = undefined
    }
    if (!control.sent) {
      void answer.catch(() => {})
      throw new Error('Control did not reach relay input synchronously')
    }
    await Promise.all([control.sent, answer])
  }

  private async sendControl(data: string, check: () => void): Promise<void> {
    if (data.length > RELAY_WRITE_CHUNK_CHARS || data.indexOf('\n') !== data.length - 1 || !data) {
      throw new Error('Expected a single relay control line')
    }
    check()
    await this.target.write(data)
  }

  constructor(
    private readonly target: RelayedInputTarget,
    close: () => Promise<void>
  ) {
    const input = (chunks: unknown[], callback: (error?: Error | null) => void): void => {
      const control = this.immediate
      if (control && !control.sent) {
        control.sent = this.sendControl(chunks.join(''), control.check)
        // A refused control has its own failure path. Failing Writable would tear down the chat.
        this.settled = control.sent.catch(() => {})
        void this.settled.then(() => callback())
        return
      }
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

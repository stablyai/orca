import { Readable, Writable } from 'node:stream'
import {
  RELAY_WRITE_CHUNK_CHARS,
  type ProviderRelayDetachPolicy
} from '../daemon/protocol/daemon-provider-relay-protocol'
import type { ProviderRelayChannel } from './provider-relay-channel'
import type { ProviderRelayRecordTaking } from './relayed-provider-consumption'
import type { ProviderRelayItemContinuation } from './relayed-provider-continuation'
import type { ProviderRelayAckFloor, RelayedProviderOutput } from './relayed-provider-output'

export type RelayState = 'attaching' | 'attached' | 'reattaching' | 'detached' | 'exited'

export type RelayedProviderChildOptions = {
  channel: ProviderRelayChannel
  relayId: string
  pid: number
  /** Read at each attach and detach, so a settings change applies to the next one. */
  policy: () => ProviderRelayDetachPolicy
  /** During quit a dropped stream is the hand-off itself, not a fault to recover from. */
  quitting?: () => boolean
  /** Acks wait for it; false (streamed text not saved yet) skips the ack unless `force` saved it. */
  durable?: (force: boolean) => Promise<boolean>
  /** Holds output until `releaseOutput()`, except the lines this lets through (answers to new requests). */
  passWhileHeld?: (line: string) => boolean
  ackFloor?: ProviderRelayAckFloor
  /** Re-keys items a cap-cut replay starts inside, so they never overwrite their saved rows. */
  continuation?: ProviderRelayItemContinuation
  /** Cap for held output before the oldest half is cut; defaults to `HELD_MAX_CHARS`. */
  heldMaxChars?: number
  /** How long a paused reader/replay may delay an exit before teardown; defaults to `EXIT_AFTER_OUTPUT_WAIT_MS`. */
  exitDrainWaitMs?: number
}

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
export type RelayedInputTarget = {
  state: () => RelayState
  ready: () => Promise<unknown>
  reattached: () => Promise<void>
  write: (data: string) => Promise<unknown>
}

/** Writes once attached; a full queue backs off, an attach in flight is waited on, never spun on. */
export async function sendRelayedInput(target: RelayedInputTarget, data: string): Promise<void> {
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
export function sendRelayedChunks(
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

/** After an agent's exit: the final output is acked so the daemon can drop the ended relay, and
 *  then nothing more is read. */
export function letGoOfExitedRelay(
  output: Pick<RelayedProviderOutput, 'settle' | 'stop'>,
  unbind: () => void
): Promise<void> {
  return output.settle().finally(() => {
    output.stop()
    unbind()
  })
}

export function createRelayedStdout(
  recordTaking: () => ProviderRelayRecordTaking
): Readable & { relayRecords: ProviderRelayRecordTaking } {
  return Object.assign(new Readable({ read() {} }), {
    relayRecords: {
      claim: () => recordTaking().claim(),
      taken: () => recordTaking().taken(),
      uncounted: () => recordTaking().uncounted(),
      seq: () => recordTaking().seq?.() ?? null
    }
  })
}

/** Relayed stdin: serializes writes onto the daemon channel and maps stream end to `close()`. */
export function createRelayedStdin(
  write: (chunks: unknown[], callback: (error?: Error | null) => void) => void,
  close: () => Promise<void>
): Writable {
  return new Writable({
    decodeStrings: false,
    write: (chunk: unknown, _encoding, callback) => write([chunk], callback),
    writev: (chunks, callback) =>
      write(
        chunks.map((entry) => entry.chunk),
        callback
      ),
    final: (callback) => {
      // stdin end is the agent's close request, as on a direct launch.
      void close().finally(() => callback())
    }
  })
}

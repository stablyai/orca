import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START
} from '#shared/terminal/input/terminal-bracketed-paste-text'
import { isTerminalInputTooLarge } from '#shared/terminal/input/terminal-input'
import { iterateTerminalPasteChunks } from '#shared/terminal/input/terminal-paste-content-chunks'
import type {
  AcceptedInputOptions,
  PtyPreconnectInputEntry
} from '../../pty-transport/input/pty-preconnect-input-buffer'
import {
  TERMINAL_PASTE_CHUNK_MAX_BYTES,
  TERMINAL_PASTE_DIRECT_MAX_BYTES
} from './terminal-paste-limits'

export const QUEUE_CLEARING_KEYS = new Set(['\x03', '\x1a', '\x1c'])

/** A write whose caller waits for the real answer. */
export type AcknowledgedWrite = {
  options?: AcceptedInputOptions
  settle: (accepted: boolean | Promise<boolean>) => void
}

export type HeldInput = {
  data: string
  paste?: PtyPreconnectInputEntry['paste']
  /** Paste text that is ready to send, as `paste` is gone by then. */
  isPaste?: boolean
  /** A large paste, cut only as it is sent: 16 MiB at once would block the window. */
  chunks?: Generator<string>
  /** Its start marker was sent and its end marker was not. */
  isUnclosed?: boolean
  /** Part of a large paste, sent with backpressure as at a ready prompt. */
  isChunk?: boolean
  acknowledged?: AcknowledgedWrite
}

export function toWritable(input: HeldInput, markers: boolean): HeldInput {
  if (!input.paste) {
    return input
  }
  const bracketed = markers || input.paste.forceMarkers
  const payload = { plainText: input.data }
  const plan = { payload, bracketed, newlinePolicy: 'terminal-cr' } as const
  const chunks = iterateTerminalPasteChunks(plan, TERMINAL_PASTE_CHUNK_MAX_BYTES)
  return isTerminalInputTooLarge(input.data, TERMINAL_PASTE_DIRECT_MAX_BYTES)
    ? { data: '', chunks, isPaste: true }
    : { data: Array.from(chunks).join(''), isPaste: true }
}

/** Takes the next write off the queue. A large paste stays in it until its last chunk is taken. */
export function takeWrite(held: HeldInput[]): HeldInput | undefined {
  const [first] = held
  if (!first?.chunks) {
    return held.shift()
  }
  const { done, value } = first.chunks.next()
  if (done) {
    held.shift()
    return takeWrite(held)
  }
  if (value === BRACKETED_PASTE_END) {
    first.isUnclosed = false
    // A refused end marker must stay queued, so it is no chunk.
    return { data: value, isPaste: true }
  }
  first.isUnclosed ||= value === BRACKETED_PASTE_START
  return { data: value, isChunk: true }
}

/** Cuts the queue in place, so what follows still waits for a chunk being sent. */
export function cutHeld(held: HeldInput[]): void {
  const [first] = held
  const needsEnd = first?.isUnclosed || first?.data === BRACKETED_PASTE_END
  // An agent can need two Ctrl+C, so one still waiting here stays.
  const keys = held.filter(({ data }) => QUEUE_CLEARING_KEYS.has(data))
  settleDropped(held.filter((input) => !keys.includes(input)))
  held.splice(0, held.length, ...(needsEnd ? [{ data: BRACKETED_PASTE_END }] : []), ...keys)
}

/** For a caller that stopped waiting: sent later, its write would be a stray fragment. */
export function dropRequest(held: HeldInput[], request: AcknowledgedWrite): void {
  const index = held.findIndex(({ acknowledged }) => acknowledged === request)
  if (index !== -1) {
    settleDropped(held.splice(index, 1))
  }
}

export function settleDropped(dropped: readonly HeldInput[]): void {
  dropped.forEach(({ acknowledged }) => acknowledged?.settle(false))
}

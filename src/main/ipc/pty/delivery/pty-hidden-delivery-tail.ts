/** Keeps the few bytes the hidden gate dropped since a PTY's hide point, so a short absence replays them on reveal instead of a scrollback-sized snapshot. */
import type { PtyHiddenOutputTail } from '../../../../shared/terminal/replay/pty-model-restore-marker'
import { advanceEscapeBoundary } from './pty-escape-boundary'
import { ptySizes } from './visibility-state'

// Replaying more than this costs about as much as parsing a default-depth snapshot.
export const HIDDEN_TAIL_MAX_CHARS = 64 * 1024
// Bounds retained bytes however many PTYs are hidden.
export const HIDDEN_TAIL_MAX_TOTAL_CHARS = 2 * 1024 * 1024

const C1_CONTROL_RE = /[\u0080-\u009f]/
// Kitty graphics APC decodes asynchronously after xterm's parse callback releases the replay guard.
const KITTY_GRAPHICS_APC = '\x1b_G'

/** A dropped chunk whose chars map 1:1 onto main's raw output seq. */
export type HiddenTailChunk = { data: string; startSeq: number; startsAtGround: boolean }

export type RetainedHiddenPtyTail = {
  // Joined once on reveal; per-chunk concatenation would copy the tail on every append.
  chunks: string[]
  chars: number
  startSeq: number
  cols: number
  rows: number
}

const tailsByPty = new Map<string, RetainedHiddenPtyTail>()
let retainedChars = 0

function fitsBudget(tailChars: number, addedChars: number): boolean {
  return (
    tailChars + addedChars <= HIDDEN_TAIL_MAX_CHARS &&
    retainedChars + addedChars <= HIDDEN_TAIL_MAX_TOTAL_CHARS
  )
}

/** Begins a tail at the first chunk dropped after a hide; false when replaying it could not be proven exact. */
export function startHiddenPtyTail(id: string, chunk: HiddenTailChunk): boolean {
  discardHiddenPtyTail(id)
  const size = ptySizes.get(id)
  if (!size || !chunk.startsAtGround || !fitsBudget(0, chunk.data.length)) {
    return false
  }
  tailsByPty.set(id, {
    chunks: chunk.data ? [chunk.data] : [],
    chars: chunk.data.length,
    startSeq: chunk.startSeq,
    cols: size.cols,
    rows: size.rows
  })
  retainedChars += chunk.data.length
  return true
}

/** False when the chunk leaves a seq gap, follows a PTY resize, or exceeds the budget; the caller then discards the tail. */
export function appendHiddenPtyTail(id: string, chunk: HiddenTailChunk): boolean {
  const tail = tailsByPty.get(id)
  const size = ptySizes.get(id)
  if (
    !tail ||
    chunk.startSeq !== tail.startSeq + tail.chars ||
    size?.cols !== tail.cols ||
    size.rows !== tail.rows ||
    !fitsBudget(tail.chars, chunk.data.length)
  ) {
    return false
  }
  if (chunk.data) {
    tail.chunks.push(chunk.data)
    tail.chars += chunk.data.length
    retainedChars += chunk.data.length
  }
  return true
}

export function takeHiddenPtyTail(id: string): RetainedHiddenPtyTail | undefined {
  const tail = tailsByPty.get(id)
  if (tail) {
    tailsByPty.delete(id)
    retainedChars -= tail.chars
  }
  return tail
}

export function discardHiddenPtyTail(id: string): void {
  takeHiddenPtyTail(id)
}

export function clearHiddenPtyTails(): void {
  tailsByPty.clear()
  retainedChars = 0
}

export function getRetainedHiddenPtyTailChars(): number {
  return retainedChars
}

/** The tail as a replayable delta, or undefined unless it runs gap-free to `streamSeq` on the same grid and ends at an escape boundary. */
export function sealHiddenPtyTail(
  id: string,
  tail: RetainedHiddenPtyTail | undefined,
  streamSeq: number | undefined
): PtyHiddenOutputTail | undefined {
  const size = ptySizes.get(id)
  if (
    !tail ||
    tail.startSeq + tail.chars !== streamSeq ||
    size?.cols !== tail.cols ||
    size.rows !== tail.rows
  ) {
    return undefined
  }
  const data = tail.chunks.join('')
  // The boundary scanner does not follow 8-bit C1 controls, and Kitty APC replies fire asynchronously after parse.
  if (
    C1_CONTROL_RE.test(data) ||
    data.includes(KITTY_GRAPHICS_APC) ||
    advanceEscapeBoundary('', data) !== ''
  ) {
    return undefined
  }
  return {
    data,
    startSeq: tail.startSeq,
    endSeq: tail.startSeq + tail.chars,
    cols: tail.cols,
    rows: tail.rows
  }
}

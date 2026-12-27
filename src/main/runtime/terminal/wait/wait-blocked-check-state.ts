import { MAX_TAIL_CHARS } from '../output/tail/terminal-tail-limits'
import { ownRetainedString } from '../../../../shared/text/own-retained-string'
import type { TerminalTailWaitState } from './terminal-wait-tail-state'

// New-chunk/short-carry prompt matches bypass throttling so blocked status publishes immediately.
const WAIT_BLOCKED_KEYWORD_PATTERN =
  /press enter|press t to trust|do you trust|trust this|trusted workspace|permission required|requires permission|allow once|allow always|update available|choose working directory|codex just got an upgrade|hooks need review/i

// Bun AOT on arm64 runs that regex about 100 times slower than Node.
const WAIT_BLOCKED_KEYWORDS =
  'bun' in process.versions ? WAIT_BLOCKED_KEYWORD_PATTERN.source.split('|') : null

const WAIT_BLOCKED_KEYWORD_CARRY_CHARS = 31

function hasWaitBlockedKeyword(text: string): boolean {
  if (!WAIT_BLOCKED_KEYWORDS) {
    return WAIT_BLOCKED_KEYWORD_PATTERN.test(text)
  }
  const lowerCased = text.toLowerCase()
  return WAIT_BLOCKED_KEYWORDS.some((keyword) => lowerCased.includes(keyword))
}

/** Retain chunks and join once per throttled scan; per-frame concatenation/slicing flattened the full 256KiB window after saturation. */
export type WaitBlockedAppendedCarry = {
  chunks: string[]
  chars: number
}

export type WaitBlockedCheckState = {
  lastAt: number
  lastWaitState: TerminalTailWaitState | null
  appended: WaitBlockedAppendedCarry
  keywordCarry: string
  timer: ReturnType<typeof setTimeout> | null
}

export function createWaitBlockedAppendedCarry(): WaitBlockedAppendedCarry {
  return { chunks: [], chars: 0 }
}

export function createWaitBlockedCheckState(): WaitBlockedCheckState {
  return {
    lastAt: 0,
    lastWaitState: null,
    appended: createWaitBlockedAppendedCarry(),
    keywordCarry: '',
    timer: null
  }
}

/** Keep exactly (previous + chunk).slice(-cap), trimming the boundary chunk; evicted output cannot anchor prompts in the retained tail. */
export function appendWaitBlockedCarry(carry: WaitBlockedAppendedCarry, chunk: string): void {
  if (chunk.length === 0) {
    return
  }
  carry.chunks.push(chunk)
  carry.chars += chunk.length
  if (carry.chars <= MAX_TAIL_CHARS) {
    return
  }
  let excess = carry.chars - MAX_TAIL_CHARS
  let dropCount = 0
  while (excess > 0 && dropCount < carry.chunks.length) {
    const head = carry.chunks[dropCount]
    if (head.length <= excess) {
      excess -= head.length
      dropCount += 1
      continue
    }
    carry.chunks[dropCount] = head.slice(excess)
    excess = 0
  }
  if (dropCount > 0) {
    carry.chunks.splice(0, dropCount)
  }
  carry.chars = MAX_TAIL_CHARS
}

export function readWaitBlockedCarry(carry: WaitBlockedAppendedCarry): string {
  return carry.chunks.length === 1 ? carry.chunks[0] : carry.chunks.join('')
}

export function resetWaitBlockedCarry(carry: WaitBlockedAppendedCarry): void {
  carry.chunks.length = 0
  carry.chars = 0
}

/** Test for blocked-prompt keywords across `state.keywordCarry` + `appendedText` without lowercasing the full chunk. */
export function matchWaitBlockedKeyword(
  state: WaitBlockedCheckState,
  appendedText: string
): boolean {
  let keywordHit: boolean
  let nextCarry: string
  if (state.keywordCarry.length === 0) {
    keywordHit = hasWaitBlockedKeyword(appendedText)
    nextCarry = appendedText.slice(-WAIT_BLOCKED_KEYWORD_CARRY_CHARS)
  } else if (appendedText.length <= WAIT_BLOCKED_KEYWORD_CARRY_CHARS) {
    const seam = `${state.keywordCarry}${appendedText}`
    keywordHit = hasWaitBlockedKeyword(seam)
    nextCarry = seam.slice(-WAIT_BLOCKED_KEYWORD_CARRY_CHARS)
  } else {
    keywordHit =
      hasWaitBlockedKeyword(appendedText) ||
      hasWaitBlockedKeyword(
        `${state.keywordCarry}${appendedText.slice(0, WAIT_BLOCKED_KEYWORD_CARRY_CHARS)}`
      )
    nextCarry = appendedText.slice(-WAIT_BLOCKED_KEYWORD_CARRY_CHARS)
  }
  // Own the tiny retained carry so it cannot pin the full output chunk.
  state.keywordCarry = ownRetainedString(nextCarry)
  return keywordHit
}

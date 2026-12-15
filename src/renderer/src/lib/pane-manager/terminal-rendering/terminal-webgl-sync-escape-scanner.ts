export { decodeXtermUtf8Bytes } from './terminal-webgl-sync-utf8-decoder'

// Matches xterm Params.maxLength: parameters beyond the 32nd are discarded.
export const XTERM_MAX_PARAMS = 32
// Matches xterm InputHandler.parse decode block size for async-pause tail offsets.
export const XTERM_LARGE_WRITE_CHARS = 131_072
export const DEC_SYNC_MODE = 2026
export const MAX_TRACKED_PARAM = 10_000
export const PARSE_GROUND = 0
export const PARSE_ESC = 1
export const PARSE_CSI_ENTRY = 2
export const PARSE_PRIV_CSI_PARAM = 3
export const ASCII_QUESTION = 63
const UNICODE_BOM = 0xfeff
const SKIP_BUDGET_EXCEEDED = -2
// Bound synchronous fallback scans under retention pressure so pathological CSI/ignore/UTF-8 backlogs never block a frame.
export const DEFAULT_SYNC_SCAN_STEP_BUDGET = 4_096
export const ENQUEUE_SYNC_SCAN_STEP_BUDGET = 2_048
export const MAX_SYNC_FALLBACK_UTF8_BYTES = 65_536

export type SyncScanState = {
  parseState: number
  curParam: number
  paramCount: number
  inSubparam: boolean
  rejectDigits: boolean
  saw2026: boolean
}

export type SyncScanBudget = {
  remainingSteps: number
  remainingUtf8Bytes?: number
}

export type SyncScanResult = 'open' | 'none' | 'budget-exceeded'

export function createSyncScanState(): SyncScanState {
  return {
    parseState: PARSE_GROUND,
    curParam: 0,
    paramCount: 1,
    inSubparam: false,
    rejectDigits: false,
    saw2026: false
  }
}

export function cloneSyncScanState(state: SyncScanState): SyncScanState {
  return { ...state }
}

function isVt500InlineIgnore(code: number): boolean {
  return (code < 0x20 && code !== 0x18 && code !== 0x1a && code !== 0x1b) || code === 0x7f
}

function enterPrivateCsi(state: SyncScanState): void {
  state.parseState = PARSE_PRIV_CSI_PARAM
  state.curParam = 0
  state.paramCount = 1
  state.inSubparam = false
  state.rejectDigits = false
  state.saw2026 = false
}

function consumeStep(budget: SyncScanBudget | undefined): boolean {
  if (!budget) {
    return true
  }
  if (budget.remainingSteps <= 0) {
    return false
  }
  budget.remainingSteps -= 1
  return true
}

/**
 * Step one decoded codepoint in a conservative VT500 DEC-2026 state machine (returns true on open).
 * Intentionally omits xterm's chunk-dependent CSI fast path so detection is chunk-boundary invariant with zero false negatives.
 */
function stepCode(code: number, state: SyncScanState): boolean {
  if (code === UNICODE_BOM) {
    return false
  }
  if (code === 0x1b) {
    state.parseState = PARSE_ESC
  } else if (code === 0x9b) {
    state.parseState = PARSE_CSI_ENTRY
  } else if (state.parseState === PARSE_ESC) {
    if (code === 0x5b) {
      state.parseState = PARSE_CSI_ENTRY
    } else if (!isVt500InlineIgnore(code)) {
      state.parseState = PARSE_GROUND
    }
  } else if (state.parseState === PARSE_CSI_ENTRY) {
    if (code === ASCII_QUESTION) {
      enterPrivateCsi(state)
    } else if (!isVt500InlineIgnore(code)) {
      state.parseState = PARSE_GROUND
    }
  } else if (state.parseState === PARSE_PRIV_CSI_PARAM) {
    if (code >= 0x30 && code <= 0x39) {
      if (!state.rejectDigits && !state.inSubparam) {
        state.curParam = Math.min(state.curParam * 10 + (code - 0x30), MAX_TRACKED_PARAM)
      }
    } else if (code === 0x3b) {
      if (!state.rejectDigits && state.curParam === DEC_SYNC_MODE) {
        state.saw2026 = true
      }
      state.inSubparam = false
      if (state.paramCount >= XTERM_MAX_PARAMS) {
        state.rejectDigits = true
        state.curParam = 0
      } else {
        state.paramCount += 1
        state.curParam = 0
      }
    } else if (code === 0x3a) {
      // Keep primary curParam intact; xterm dispatches primary params even when subparams follow.
      state.inSubparam = true
    } else if (code === 0x68) {
      if (state.saw2026 || (!state.rejectDigits && state.curParam === DEC_SYNC_MODE)) {
        return true
      }
      state.parseState = PARSE_GROUND
    } else if (!isVt500InlineIgnore(code)) {
      state.parseState = PARSE_GROUND
    }
  }
  return false
}

function skipTrailingIgnoreAndBom(
  codeAt: (index: number) => number,
  from: number,
  minIndex: number,
  budget?: SyncScanBudget
): number {
  let idx = from
  while (idx >= minIndex) {
    if (!consumeStep(budget)) {
      return SKIP_BUDGET_EXCEEDED
    }
    const code = codeAt(idx)
    if (code === UNICODE_BOM || isVt500InlineIgnore(code)) {
      idx -= 1
      continue
    }
    break
  }
  return idx
}

function updateGroundTailState(
  codeAt: (index: number) => number,
  minIndex: number,
  endIndex: number,
  state: SyncScanState,
  budget?: SyncScanBudget
): boolean {
  const tail = skipTrailingIgnoreAndBom(codeAt, endIndex, minIndex, budget)
  if (tail === SKIP_BUDGET_EXCEEDED) {
    return false
  }
  if (tail < minIndex) {
    return true
  }
  const code = codeAt(tail)
  if (code === 0x1b) {
    state.parseState = PARSE_ESC
  } else if (code === 0x9b) {
    state.parseState = PARSE_CSI_ENTRY
  } else if (code === 0x5b) {
    const beforeBracket = skipTrailingIgnoreAndBom(codeAt, tail - 1, minIndex, budget)
    if (beforeBracket === SKIP_BUDGET_EXCEEDED) {
      return false
    }
    if (beforeBracket >= minIndex && codeAt(beforeBracket) === 0x1b) {
      state.parseState = PARSE_CSI_ENTRY
    }
  }
  return true
}

function isQuestionPrecededByCsiEntry(
  codeAt: (index: number) => number,
  questionIdx: number,
  minIndex: number,
  budget?: SyncScanBudget
): 'yes' | 'no' | 'budget-exceeded' {
  const prev = skipTrailingIgnoreAndBom(codeAt, questionIdx - 1, minIndex, budget)
  if (prev === SKIP_BUDGET_EXCEEDED) {
    return 'budget-exceeded'
  }
  if (prev < minIndex) {
    return 'no'
  }
  const prevCode = codeAt(prev)
  if (prevCode === 0x9b) {
    return 'yes'
  }
  if (prevCode === 0x5b) {
    const beforeBracket = skipTrailingIgnoreAndBom(codeAt, prev - 1, minIndex, budget)
    if (beforeBracket === SKIP_BUDGET_EXCEEDED) {
      return 'budget-exceeded'
    }
    return beforeBracket >= minIndex && codeAt(beforeBracket) === 0x1b ? 'yes' : 'no'
  }
  return 'no'
}

function scanIndexedForSyncOpen(
  end: number,
  startOffset: number,
  codeAt: (index: number) => number,
  findQuestion: (from: number) => number,
  state: SyncScanState,
  budget?: SyncScanBudget
): SyncScanResult {
  let i = startOffset
  while (i < end) {
    if (state.parseState === PARSE_GROUND) {
      const q = findQuestion(i)
      if (q === -1 || q >= end) {
        if (!consumeStep(budget)) {
          return 'budget-exceeded'
        }
        return updateGroundTailState(codeAt, i, end - 1, state, budget) ? 'none' : 'budget-exceeded'
      }
      if (!consumeStep(budget)) {
        return 'budget-exceeded'
      }
      const preceded = isQuestionPrecededByCsiEntry(codeAt, q, i, budget)
      if (preceded === 'budget-exceeded') {
        return 'budget-exceeded'
      }
      if (preceded === 'no') {
        i = q + 1
        continue
      }
      enterPrivateCsi(state)
      i = q + 1
      continue
    }
    if (!consumeStep(budget)) {
      return 'budget-exceeded'
    }
    if (stepCode(codeAt(i++), state)) {
      return 'open'
    }
  }
  return 'none'
}

/**
 * Anchored O(N) scan for any DEC-2026 open (?...2026...h), skipping non-private escapes via indexOf('?').
 * Meters every forward and backward inspected unit when `budget` is provided.
 */
export function scanStringForSyncOpen(
  chunk: string,
  state: SyncScanState,
  budget?: SyncScanBudget,
  startOffset = 0
): SyncScanResult {
  if (startOffset >= chunk.length) {
    return 'none'
  }
  return scanIndexedForSyncOpen(
    chunk.length,
    startOffset,
    (idx) => chunk.charCodeAt(idx),
    (from) => chunk.indexOf('?', from),
    state,
    budget
  )
}

/** Advance only until a non-GROUND parser state returns to GROUND (or opens DEC-2026), returning the next unread index. */
export function advanceUntilGroundState(
  chunk: string,
  state: SyncScanState,
  budget?: SyncScanBudget,
  startOffset = 0
): { result: SyncScanResult; nextIndex: number } {
  const len = chunk.length
  let i = startOffset
  while (i < len && state.parseState !== PARSE_GROUND) {
    if (!consumeStep(budget)) {
      return { result: 'budget-exceeded', nextIndex: i }
    }
    if (stepCode(chunk.charCodeAt(i++), state)) {
      return { result: 'open', nextIndex: i }
    }
  }
  return { result: 'none', nextIndex: i }
}

export function stringContainsSyncOpen(chunk: string, state: SyncScanState): boolean {
  return scanStringForSyncOpen(chunk, state) === 'open'
}

export function scanCodepointsForSyncOpen(
  buffer: Uint32Array,
  start: number,
  end: number,
  state: SyncScanState,
  budget?: SyncScanBudget
): SyncScanResult {
  if (start >= end) {
    return 'none'
  }
  return scanIndexedForSyncOpen(
    end,
    start,
    (idx) => buffer[idx],
    (from) => buffer.indexOf(ASCII_QUESTION, from),
    state,
    budget
  )
}

export function codepointsContainSyncOpen(
  buffer: Uint32Array,
  start: number,
  end: number,
  state: SyncScanState
): boolean {
  return scanCodepointsForSyncOpen(buffer, start, end, state) === 'open'
}

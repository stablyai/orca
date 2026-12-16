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

export type SyncScanState = {
  parseState: number
  curParam: number
  paramCount: number
  inSubparam: boolean
  rejectDigits: boolean
  saw2026: boolean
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

function skipTrailingIgnoreAndBom(chunk: string, from: number): number {
  let idx = from
  while (idx >= 0) {
    const code = chunk.charCodeAt(idx)
    if (code === UNICODE_BOM || isVt500InlineIgnore(code)) {
      idx -= 1
      continue
    }
    break
  }
  return idx
}

/** Strictly O(N) scan for any DEC-2026 open (?...2026...h) across arbitrary string writes. */
export function stringContainsSyncOpen(chunk: string, state: SyncScanState): boolean {
  const len = chunk.length
  if (len === 0) {
    return false
  }
  // Fast path: a GROUND-state chunk without '?' cannot open DEC-2026; check only for a trailing ESC / ESC[ / C1 CSI.
  if (state.parseState === PARSE_GROUND && !chunk.includes('?')) {
    const tail = skipTrailingIgnoreAndBom(chunk, len - 1)
    if (tail >= 0) {
      const code = chunk.charCodeAt(tail)
      if (code === 0x1b) {
        state.parseState = PARSE_ESC
      } else if (code === 0x9b) {
        state.parseState = PARSE_CSI_ENTRY
      } else if (code === 0x5b) {
        const beforeBracket = skipTrailingIgnoreAndBom(chunk, tail - 1)
        if (beforeBracket >= 0 && chunk.charCodeAt(beforeBracket) === 0x1b) {
          state.parseState = PARSE_CSI_ENTRY
        }
      }
    }
    return false
  }

  let nextEsc = chunk.indexOf('\x1b')
  let nextCsi = chunk.indexOf('\x9b')
  let i = 0
  while (i < len) {
    if (state.parseState === PARSE_GROUND) {
      if (nextEsc !== -1 && nextEsc < i) {
        nextEsc = chunk.indexOf('\x1b', i)
      }
      if (nextCsi !== -1 && nextCsi < i) {
        nextCsi = chunk.indexOf('\x9b', i)
      }
      let jumpTo = len
      if (nextEsc !== -1 && nextEsc < jumpTo) {
        jumpTo = nextEsc
      }
      if (nextCsi !== -1 && nextCsi < jumpTo) {
        jumpTo = nextCsi
      }
      if (jumpTo > i) {
        i = jumpTo
        continue
      }
    }
    if (stepCode(chunk.charCodeAt(i++), state)) {
      return true
    }
  }
  return false
}

export function codepointsContainSyncOpen(
  buffer: Uint32Array,
  start: number,
  end: number,
  state: SyncScanState
): boolean {
  for (let i = start; i < end; i++) {
    if (stepCode(buffer[i], state)) {
      return true
    }
  }
  return false
}

/** Matches xterm's Utf8ToUtf32 decoder: carries incomplete multi-byte tails in `interim` and discards invalid/overlong/surrogate bytes. */
export function decodeXtermUtf8Bytes(bytes: Uint8Array, interim: number[]): string {
  const out: string[] = []
  let idx = 0
  const len = bytes.length
  const expectedLen = (lead: number): number =>
    (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : (lead & 0xf8) === 0xf0 ? 4 : 0
  const emitSeq = (seq: number[]): void => {
    const minCp = seq.length === 2 ? 0x80 : seq.length === 3 ? 0x800 : 0x10000
    let cp = seq[0] & (seq.length === 2 ? 0x1f : seq.length === 3 ? 0x0f : 0x07)
    for (let k = 1; k < seq.length; k++) {
      cp = (cp << 6) | (seq[k] & 0x3f)
    }
    if (cp >= minCp && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) && cp !== UNICODE_BOM) {
      out.push(String.fromCodePoint(cp))
    }
  }
  const finishSeq = (seq: number[], needed: number): boolean => {
    while (seq.length < needed && idx < len) {
      if ((bytes[idx] & 0xc0) !== 0x80) {
        return false
      }
      seq.push(bytes[idx++])
    }
    return true
  }

  if (interim.length > 0) {
    const needed = expectedLen(interim[0])
    if (needed === 0 || !finishSeq(interim, needed)) {
      interim.length = 0
    } else if (interim.length === needed) {
      emitSeq(interim)
      interim.length = 0
    } else {
      return ''
    }
  }
  while (idx < len) {
    const b = bytes[idx++]
    if (b < 0x80) {
      out.push(String.fromCharCode(b))
      continue
    }
    const needed = expectedLen(b)
    if (needed === 0) {
      continue
    }
    const seq = [b]
    if (!finishSeq(seq, needed)) {
      continue
    }
    if (seq.length < needed) {
      interim.push(...seq)
      break
    }
    emitSeq(seq)
  }
  return out.join('')
}

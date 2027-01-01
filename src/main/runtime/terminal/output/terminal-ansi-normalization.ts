import { MAX_TAIL_PENDING_ANSI_CHARS } from './tail/terminal-tail-limits'
import {
  classifyTerminalEscapeIntroducer,
  findTerminalEscapeSequenceEnd
} from '#shared/terminal/protocol/escape/terminal-escape-introducer'
import { ownRetainedString } from '#shared/text/own-retained-string'
import { parseTerminalOscColorQuery } from '#shared/terminal/protocol/queries/terminal-osc-color-reply'

export type TerminalChunkActivity = 'other' | 'query' | 'query-prefix' | 'unknown-prefix'

const PRIMARY_DA_QUERIES = ['\x1b[c', '\x1b[0c'] as const

export function parseAnsiControlSequence(
  value: string,
  escapeIndex: number
):
  | { kind: 'csi'; final: string; params: string; firstParam: number | null; endIndex: number }
  | {
      kind: 'other'
      endIndex: number
    }
  | null {
  // charCodeAt, not value[i]: indexing mints a one-char string on every escape.
  const introducer = classifyTerminalEscapeIntroducer(value.charCodeAt(escapeIndex + 1))
  const endIndex = findTerminalEscapeSequenceEnd(value, escapeIndex, introducer)
  if (endIndex === -1) {
    return null
  }
  if (introducer !== 'csi') {
    return { kind: 'other', endIndex }
  }
  return parseTerminalCsiAtEnd(value, escapeIndex, endIndex)
}

function parseTerminalCsiAtEnd(value: string, escapeIndex: number, endIndex: number) {
  const params = value.slice(escapeIndex + 2, endIndex)
  const firstParamMatch = /^(\d+)/.exec(params)
  return {
    kind: 'csi' as const,
    final: value[endIndex] ?? '',
    params,
    firstParam: firstParamMatch ? Number(firstParamMatch[1]) : null,
    endIndex
  }
}

export function hasCanonicalNumericCsiParams(params: string): boolean {
  for (let index = 0; index < params.length; index += 1) {
    const code = params.charCodeAt(index)
    if ((code < 0x30 || code > 0x39) && code !== 0x3b) {
      return false
    }
  }
  return true
}

function isCanonicalNumericCsiRange(value: string, start: number, end: number): boolean {
  for (let index = start; index < end; index += 1) {
    const code = value.charCodeAt(index)
    if ((code < 0x30 || code > 0x39) && code !== 0x3b) {
      return false
    }
  }
  return true
}

/** Validate a kept preview CSI in-place without slicing params or running regexes. */
function isKeptPreviewCsi(
  value: string,
  paramStart: number,
  endIndex: number,
  finalCode: number
): boolean {
  if (!isTerminalPreviewLineControlFinal(finalCode)) {
    return false
  }
  if (finalCode !== 0x4b) {
    return isCanonicalNumericCsiRange(value, paramStart, endIndex)
  }
  // Mode 0/1/2 for CSI K; empty first param defaults to 0.
  let mode = 0
  let inFirstParam = true
  for (let index = paramStart; index < endIndex; index += 1) {
    const code = value.charCodeAt(index)
    if (code === 0x3b) {
      inFirstParam = false
      continue
    }
    if (code < 0x30 || code > 0x39) {
      return false
    }
    if (inFirstParam) {
      mode = mode * 10 + (code - 0x30)
      if (mode > 2) {
        return false
      }
    }
  }
  return true
}

export function containsTerminalVerticalLineControl(value: string): boolean {
  // Only ESC can introduce a vertical control; ordinary output needs no code-unit walk.
  for (let index = value.indexOf('\x1b'); index !== -1; index = value.indexOf('\x1b', index + 1)) {
    const introducer = classifyTerminalEscapeIntroducer(value.charCodeAt(index + 1))
    const endIndex = findTerminalEscapeSequenceEnd(value, index, introducer)
    if (endIndex === -1) {
      return false
    }
    if (
      introducer === 'csi' &&
      value.charCodeAt(endIndex) === 0x41 &&
      isCanonicalNumericCsiRange(value, index + 2, endIndex)
    ) {
      return true
    }
    index = endIndex
  }
  return false
}

/** Carried as pending ANSI while the current line may hold text painted elsewhere on the screen. */
export const PENDING_CURSOR_JUMP = '\x1b[H'

/** Dropped controls that put the cursor somewhere the tail cannot follow. */
function isCursorJump(value: string, start: number, end: number, finalCode: number): boolean {
  if (finalCode === 0x48 || finalCode === 0x66 || finalCode === 0x64) {
    return true
  }
  if ((finalCode !== 0x68 && finalCode !== 0x6c) || value.charCodeAt(start) !== 0x3f) {
    return false
  }
  // No slice: apps switch other private modes on every frame.
  let mode = 0
  for (let index = start + 1; index <= end; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0x30 && code <= 0x39) {
      mode = mode * 10 + (code - 0x30)
    } else if (mode === 47 || mode === 1047 || mode === 1049) {
      return true
    } else {
      mode = 0
    }
  }
  return false
}

function pendingControls(cursorJumped: boolean, carriageReturn: boolean, tail: string): string {
  return `${cursorJumped ? PENDING_CURSOR_JUMP : ''}${carriageReturn ? '\r' : ''}${tail}`
}

function isPartialTerminalQueryEscape(
  introducer: ReturnType<typeof classifyTerminalEscapeIntroducer>,
  combined: string,
  index: number,
  tail: string
): boolean {
  return (
    PRIMARY_DA_QUERIES.some((query) => query.startsWith(tail)) ||
    (introducer === 'osc' && parseTerminalOscColorQuery(combined, index).kind === 'partial')
  )
}

function isCompleteTerminalQueryEscape(
  introducer: ReturnType<typeof classifyTerminalEscapeIntroducer>,
  combined: string,
  index: number,
  endIndex: number
): boolean {
  if (introducer === 'osc') {
    const parsed = parseTerminalOscColorQuery(combined, index)
    return parsed.kind === 'match' && parsed.endIndex === endIndex + 1
  }
  return (
    introducer === 'csi' &&
    PRIMARY_DA_QUERIES.some(
      (query) => query.length === endIndex - index + 1 && combined.startsWith(query, index)
    )
  )
}

function buildNormalizedTerminalChunk(
  parts: string[] | null,
  cursorJumped: boolean,
  carriageReturnPending: boolean,
  tail: string,
  hasVerticalControl: boolean,
  activity: TerminalChunkActivity
): {
  text: string
  pendingAnsi: string
  hasVerticalControl: boolean
  activity: TerminalChunkActivity
} {
  return {
    text: parts === null ? '' : parts.join(''),
    pendingAnsi: pendingControls(cursorJumped, carriageReturnPending, tail),
    hasVerticalControl,
    activity
  }
}

function resolvePartialEscapeActivity(
  queryOnly: boolean,
  introducer: ReturnType<typeof classifyTerminalEscapeIntroducer>,
  combined: string,
  index: number,
  tail: string
): TerminalChunkActivity {
  return queryOnly && isPartialTerminalQueryEscape(introducer, combined, index, tail)
    ? 'query-prefix'
    : 'unknown-prefix'
}

export function normalizeTerminalChunk(
  chunk: string,
  pendingAnsi: string = '',
  classifyQueries = false
): {
  text: string
  pendingAnsi: string
  hasVerticalControl: boolean
  activity: TerminalChunkActivity
} {
  let cursorJumped = pendingAnsi.startsWith(PENDING_CURSOR_JUMP)
  const carried = cursorJumped ? pendingAnsi.slice(PENDING_CURSOR_JUMP.length) : pendingAnsi
  const combined = carried.length > 0 ? `${carried}${chunk}` : chunk
  const len = combined.length
  let parts: string[] | null = null
  let carriageReturnPending = false
  let hasVerticalControl = false
  let textStart = 0
  let queryOnly = classifyQueries && combined.charCodeAt(0) === 0x1b

  // Single pass without closure allocation: plain text avoids `parts`, ANSI chunks avoid a pre-scan.
  for (let index = 0; index < len; index += 1) {
    const code = combined.charCodeAt(index)
    if (code >= 0x20 && code < 0x7f) {
      continue
    }
    if (code === 0x1b) {
      if (index > textStart) {
        queryOnly = false
        if (parts === null) {
          parts = []
        }
        if (carriageReturnPending && combined.charCodeAt(textStart) !== 0x0a) {
          parts.push('\r')
        }
        carriageReturnPending = false
        parts.push(combined.slice(textStart, index))
      }
      if (index + 1 >= len) {
        return buildNormalizedTerminalChunk(
          parts,
          cursorJumped,
          carriageReturnPending,
          combined.slice(index),
          hasVerticalControl,
          queryOnly ? 'query-prefix' : 'unknown-prefix'
        )
      }
      const introducer = classifyTerminalEscapeIntroducer(combined.charCodeAt(index + 1))
      const endIndex = findTerminalEscapeSequenceEnd(combined, index, introducer)
      if (endIndex === -1) {
        // Own the tail so it stops pinning the consumed chunk it was sliced from.
        const tail = ownRetainedString(trimPendingAnsiControl(combined.slice(index)))
        return buildNormalizedTerminalChunk(
          parts,
          cursorJumped,
          carriageReturnPending,
          tail,
          hasVerticalControl,
          resolvePartialEscapeActivity(queryOnly, introducer, combined, index, tail)
        )
      }
      if (queryOnly) {
        queryOnly = isCompleteTerminalQueryEscape(introducer, combined, index, endIndex)
      }
      if (introducer === 'csi') {
        const finalCode = combined.charCodeAt(endIndex)
        if (isKeptPreviewCsi(combined, index + 2, endIndex, finalCode)) {
          // Preserve Codex ANSI-only redraws so the tail overwrites the previous frame.
          if (parts === null) {
            parts = []
          }
          if (carriageReturnPending) {
            // ESC (0x1b) is never LF (0x0a).
            parts.push('\r')
            carriageReturnPending = false
          }
          parts.push(combined.slice(index, endIndex + 1))
          if (finalCode === 0x41) {
            hasVerticalControl = true
          }
        } else if (!cursorJumped) {
          cursorJumped = isCursorJump(combined, index + 2, endIndex, finalCode)
        }
      }
      index = endIndex
      textStart = index + 1
      continue
    }
    queryOnly = false
    if (code === 0x0d) {
      if (index > textStart) {
        if (parts === null) {
          parts = []
        }
        if (carriageReturnPending && combined.charCodeAt(textStart) !== 0x0a) {
          parts.push('\r')
        }
        parts.push(combined.slice(textStart, index))
      }
      carriageReturnPending = true
      // zsh's unfinished-line mark ends in `\r \r`; the tail recognizes it only whole.
      if (index === textStart + 1 && parts?.at(-1) === ' ' && parts.at(-2) === '\r') {
        if (cursorJumped) {
          // Same effect, but no mark: the line may be an erased screen, so the prompt overwrites it.
          parts[parts.length - 2] = '\r\r'
        } else {
          parts.push('\r')
          carriageReturnPending = false
        }
      }
      textStart = index + 1
      continue
    }
    if (code === 0x0a) {
      cursorJumped = false
      continue
    }
    if (code === 0x08 || code === 0x09) {
      continue
    }
    if (!isTerminalPreviewPrintableCodeUnit(code)) {
      if (index > textStart) {
        if (parts === null) {
          parts = []
        }
        if (carriageReturnPending && combined.charCodeAt(textStart) !== 0x0a) {
          parts.push('\r')
        }
        carriageReturnPending = false
        parts.push(combined.slice(textStart, index))
      }
      textStart = index + 1
    }
  }

  if (parts === null && !carriageReturnPending && textStart === 0) {
    return {
      text: combined,
      pendingAnsi: pendingControls(cursorJumped, false, ''),
      hasVerticalControl: false,
      activity: 'other'
    }
  }
  if (len > textStart) {
    queryOnly = false
    if (parts === null) {
      parts = []
    }
    if (carriageReturnPending && combined.charCodeAt(textStart) !== 0x0a) {
      parts.push('\r')
    }
    carriageReturnPending = false
    parts.push(combined.slice(textStart, len))
  }
  return buildNormalizedTerminalChunk(
    parts,
    cursorJumped,
    carriageReturnPending,
    '',
    hasVerticalControl,
    queryOnly ? 'query' : 'other'
  )
}

function isTerminalPreviewPrintableCodeUnit(code: number): boolean {
  return code >= 0x20 && code !== 0x7f && (code < 0x80 || code > 0x9f)
}

function trimPendingAnsiControl(value: string): string {
  if (value.length <= MAX_TAIL_PENDING_ANSI_CHARS) {
    return value
  }
  const introducer = value.slice(0, Math.min(2, value.length))
  const suffixBudget = Math.max(0, MAX_TAIL_PENDING_ANSI_CHARS - introducer.length)
  return `${introducer}${value.slice(-suffixBudget)}`
}

/** CSI finals that affect retained preview rows; the sole gate for isKeptPreviewCsi. */
function isTerminalPreviewLineControlFinal(code: number): boolean {
  return (
    code === 0x4b ||
    code === 0x41 ||
    code === 0x47 ||
    code === 0x60 ||
    code === 0x44 ||
    code === 0x43
  )
}

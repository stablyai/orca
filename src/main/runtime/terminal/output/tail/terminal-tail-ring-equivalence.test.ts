import { describe, expect, it } from 'vitest'
import {
  classifyTerminalEscapeIntroducer,
  type TerminalEscapeIntroducer
} from '../../../../../shared/terminal/protocol/escape/terminal-escape-introducer'
import { ownRetainedString } from '../../../../../shared/text/own-retained-string'
import { sliceTailAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import { terminalWaitBlockedSentinelRe } from '../../../agent-state-rules/blocked-text-layer'
import { normalizeTerminalChunk } from '../terminal-ansi-normalization'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING,
  type TerminalLineRing
} from './terminal-line-ring'
import { appendNormalizedToTailBuffer } from './terminal-tail-buffer'
import {
  applyTerminalLineControls,
  clampTerminalPreviewCursor,
  trimTerminalLineRight
} from './terminal-tail-line-controls'
import {
  MAX_PREVIEW_CHARS,
  MAX_PREVIEW_LINES,
  MAX_TAIL_CHARS,
  MAX_TAIL_LINES,
  MAX_TAIL_PARTIAL_CHARS,
  MAX_TAIL_PENDING_ANSI_CHARS
} from './terminal-tail-limits'
import { readTerminalTail, terminalLastOutput } from './terminal-tail-read'
import {
  appendNormalizedToMultilineTailBufferUnwindowed,
  type RetainedTailRedrawCursor
} from './terminal-tail-redraw-buffer'
import {
  getTerminalTailSentinelFullScanCount,
  getTerminalTailSentinelMatches,
  tailMayContainBlockedSignal
} from './terminal-tail-sentinel-index'
import {
  appendCompletedTerminalTranscript,
  buildPreview,
  createLineRingFromLines,
  detachSharedTailRings,
  ensureOwnedTailRings,
  readTerminalTailPreview,
  tailStateMatches
} from './terminal-tail-state'
import {
  buildTerminalWaitText,
  computeTerminalTailWaitState
} from '../../wait/terminal-wait-tail-state'

const ESC = '\u001b'

// ============================================================================
// Frozen pre-change oracle (origin/main before M4 ring/fast-path changes).
// Kept verbatim so tests catch any semantic drift in normalization, controls,
// ring caps, transcript retention, or lazy previews.
// ============================================================================

function legacyFindEscapeEnd(
  value: string,
  escapeIndex: number,
  introducer: TerminalEscapeIntroducer
): number {
  if (introducer === 'csi') {
    for (let i = escapeIndex + 2; i < value.length; i += 1) {
      const code = value.charCodeAt(i)
      if (code >= 0x40 && code <= 0x7e) {
        return i
      }
    }
    return -1
  }
  if (introducer === 'osc' || introducer === 'string') {
    for (let i = escapeIndex + 2; i < value.length; i += 1) {
      const code = value.charCodeAt(i)
      if (code === 0x07 && introducer === 'osc') {
        return i
      }
      if (code === 0x1b && value.charCodeAt(i + 1) === 0x5c) {
        return i + 1
      }
    }
    return -1
  }
  return escapeIndex + 1
}

function legacyParseAnsiControl(value: string, escapeIndex: number) {
  const introducer = classifyTerminalEscapeIntroducer(value.charCodeAt(escapeIndex + 1))
  const endIndex = legacyFindEscapeEnd(value, escapeIndex, introducer)
  if (endIndex === -1) {
    return null
  }
  if (introducer !== 'csi') {
    return { kind: 'other' as const, endIndex }
  }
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

function legacyHasCanonicalCsiParams(params: string): boolean {
  return /^[0-9;]*$/.test(params)
}

function legacyContainsVerticalControl(value: string): boolean {
  for (let i = value.indexOf('\x1b'); i !== -1; i = value.indexOf('\x1b', i + 1)) {
    const introducer = classifyTerminalEscapeIntroducer(value.charCodeAt(i + 1))
    const endIndex = legacyFindEscapeEnd(value, i, introducer)
    if (endIndex === -1) {
      return false
    }
    if (
      introducer === 'csi' &&
      value.charCodeAt(endIndex) === 0x41 &&
      legacyHasCanonicalCsiParams(value.slice(i + 2, endIndex))
    ) {
      return true
    }
    i = endIndex
  }
  return false
}

function legacyTrimPendingAnsi(value: string): string {
  if (value.length <= MAX_TAIL_PENDING_ANSI_CHARS) {
    return value
  }
  const introducer = value.slice(0, Math.min(2, value.length))
  const suffixBudget = Math.max(0, MAX_TAIL_PENDING_ANSI_CHARS - introducer.length)
  return `${introducer}${value.slice(-suffixBudget)}`
}

function legacyNeedsNormalization(chunk: string): boolean {
  for (let i = 0; i < chunk.length; i += 1) {
    const code = chunk.charCodeAt(i)
    if (
      code === 0x1b ||
      code === 0x7f ||
      code === 0x0d ||
      code < 0x09 ||
      (code > 0x0a && code < 0x20) ||
      (code >= 0x80 && code <= 0x9f)
    ) {
      return true
    }
  }
  return false
}

function legacyNormalizeTerminalChunk(
  chunk: string,
  pendingAnsi: string = ''
): { text: string; pendingAnsi: string } {
  if (pendingAnsi.length === 0 && !legacyNeedsNormalization(chunk)) {
    return { text: chunk, pendingAnsi: '' }
  }
  const combined = `${pendingAnsi}${chunk}`
  const parts: string[] = []
  let carriageReturnPending = false
  const appendSpan = (start: number, end: number): void => {
    if (end <= start) {
      return
    }
    if (carriageReturnPending && combined.charCodeAt(start) !== 0x0a) {
      parts.push('\r')
    }
    carriageReturnPending = false
    parts.push(combined.slice(start, end))
  }
  const finish = (pendingTail: string) => ({
    text: parts.join(''),
    pendingAnsi: carriageReturnPending ? `\r${pendingTail}` : pendingTail
  })

  let textStart = 0
  for (let i = 0; i < combined.length; i += 1) {
    const code = combined.charCodeAt(i)
    if (code >= 0x20 && code < 0x7f) {
      continue
    }
    if (code === 0x1b) {
      appendSpan(textStart, i)
      if (i + 1 >= combined.length) {
        return finish(combined.slice(i))
      }
      const introducer = classifyTerminalEscapeIntroducer(combined.charCodeAt(i + 1))
      const endIndex = legacyFindEscapeEnd(combined, i, introducer)
      if (endIndex === -1) {
        return finish(legacyTrimPendingAnsi(combined.slice(i)))
      }
      const finalCode = combined.charCodeAt(endIndex)
      if (
        introducer === 'csi' &&
        (finalCode === 0x4b ||
          finalCode === 0x41 ||
          finalCode === 0x47 ||
          finalCode === 0x60 ||
          finalCode === 0x44 ||
          finalCode === 0x43)
      ) {
        const parsed = legacyParseAnsiControl(combined, i)
        if (
          parsed?.kind === 'csi' &&
          legacyHasCanonicalCsiParams(parsed.params) &&
          (parsed.final !== 'K' ||
            (parsed.firstParam ?? 0) === 0 ||
            (parsed.firstParam ?? 0) === 1 ||
            (parsed.firstParam ?? 0) === 2)
        ) {
          appendSpan(i, endIndex + 1)
        }
      }
      i = endIndex
      textStart = i + 1
      continue
    }
    if (code === 0x0d) {
      appendSpan(textStart, i)
      carriageReturnPending = true
      textStart = i + 1
      continue
    }
    if (code === 0x08 || code === 0x09 || code === 0x0a) {
      continue
    }
    if (!(code >= 0x20 && code !== 0x7f && (code < 0x80 || code > 0x9f))) {
      appendSpan(textStart, i)
      textStart = i + 1
    }
  }
  appendSpan(textStart, combined.length)
  return finish('')
}

function legacyApplyLineControls(line: string): {
  text: string
  cursorColumn: number
  hadControl: boolean
} {
  const carriageIndex = line.lastIndexOf('\r')
  const latestRedraw = carriageIndex !== -1 ? line.slice(carriageIndex + 1) : line
  if (!latestRedraw.includes('\u0008') && !latestRedraw.includes('\u001b')) {
    return {
      text: latestRedraw,
      cursorColumn: latestRedraw.length,
      hadControl: carriageIndex !== -1
    }
  }
  const chars: string[] = []
  let cursor = 0
  for (let i = 0; i < latestRedraw.length; i += 1) {
    const char = latestRedraw[i]!
    if (char === '\u0008') {
      if (cursor > 0) {
        cursor -= 1
      }
    } else if (char === '\u001b') {
      const parsed = legacyParseAnsiControl(latestRedraw, i)
      if (!parsed) {
        continue
      }
      i = parsed.endIndex
      if (parsed.kind !== 'csi' || !legacyHasCanonicalCsiParams(parsed.params)) {
        continue
      }
      if (parsed.final === 'K') {
        const mode = parsed.firstParam ?? 0
        if (mode === 0) {
          chars.length = cursor
        } else if (mode === 1) {
          chars.fill(' ', 0, Math.min(cursor + 1, chars.length))
        } else if (mode === 2) {
          chars.length = 0
        }
      } else if (parsed.final === 'G' || parsed.final === '`') {
        cursor = clampTerminalPreviewCursor((parsed.firstParam ?? 1) - 1)
      } else if (parsed.final === 'D') {
        cursor = Math.max(0, cursor - (parsed.firstParam ?? 1))
      } else if (parsed.final === 'C') {
        cursor = clampTerminalPreviewCursor(cursor + (parsed.firstParam ?? 1))
      }
    } else {
      if (cursor > chars.length) {
        const oldLength = chars.length
        chars.length = cursor
        chars.fill(' ', oldLength, cursor)
      }
      if (cursor >= chars.length) {
        chars.push(char)
      } else {
        chars[cursor] = char
      }
      cursor += 1
    }
  }
  return { text: chars.join(''), cursorColumn: cursor, hadControl: true }
}

function legacyAppendTail(
  previousLines: string[],
  previousPartialLine: string,
  normalizedChunk: string,
  previousRedrawCursor: RetainedTailRedrawCursor | null
): {
  lines: string[]
  partialLine: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  newCompleteLines: number
  newlyCompletedLines: string[]
} {
  if (normalizedChunk.length === 0) {
    return {
      lines: previousLines,
      partialLine: previousPartialLine,
      redrawCursor: previousRedrawCursor,
      truncated: false,
      newCompleteLines: 0,
      newlyCompletedLines: []
    }
  }
  const previousPartialWasCapped = previousPartialLine.length > MAX_TAIL_PARTIAL_CHARS
  const boundedPrevPartial = previousPartialLine.slice(-MAX_TAIL_PARTIAL_CHARS)
  const combined = `${boundedPrevPartial}${normalizedChunk}`
  if (previousRedrawCursor || legacyContainsVerticalControl(combined)) {
    return appendNormalizedToMultilineTailBufferUnwindowed(
      previousLines,
      boundedPrevPartial,
      normalizedChunk,
      previousPartialWasCapped,
      previousRedrawCursor
    )
  }
  const rawParts = combined.split('\n')
  const newCompleteLines = rawParts.length - 1
  const completeSegments = rawParts.slice(
    Math.max(0, newCompleteLines - MAX_TAIL_LINES),
    newCompleteLines
  )
  const pieces: string[] = []
  let pieceChars = 0
  for (let i = completeSegments.length - 1; i >= 0; i -= 1) {
    const line = legacyApplyLineControls(completeSegments[i]!).text
    pieces.push(line)
    pieceChars += line.length
    if (pieceChars > MAX_TAIL_CHARS) {
      break
    }
  }
  pieces.reverse()
  const newlyCompletedLines = pieces.map(trimTerminalLineRight)
  const partialResult = legacyApplyLineControls(rawParts.at(-1)!)
  const nextPartialLine = trimTerminalLineRight(partialResult.text)
  const retainedPartial =
    nextPartialLine.length >= MAX_TAIL_PARTIAL_CHARS
      ? sliceTailAtCodeUnitLimit(nextPartialLine, MAX_TAIL_PARTIAL_CHARS)
      : partialResult.text.slice(0, MAX_TAIL_PARTIAL_CHARS)
  const partialCharacters = Math.min(retainedPartial.length, nextPartialLine.length)
  const omittedNew = newCompleteLines - pieces.length
  const carriesPrev = newCompleteLines === 0 || omittedNew === 0
  let lines = carriesPrev ? [...previousLines, ...newlyCompletedLines] : [...newlyCompletedLines]
  let capTruncated = false
  if (lines.length > MAX_TAIL_LINES) {
    lines = lines.slice(lines.length - MAX_TAIL_LINES)
    capTruncated = true
  }
  if (
    newCompleteLines > 0 ||
    partialCharacters > trimTerminalLineRight(previousPartialLine).length
  ) {
    let totalChars = lines.reduce((sum, l) => sum + l.length, 0)
    let drop = 0
    while (drop < lines.length && totalChars > MAX_TAIL_CHARS - partialCharacters) {
      totalChars -= lines[drop]!.length
      drop += 1
    }
    if (drop > 0) {
      lines = lines.slice(drop)
      capTruncated = true
    }
  }
  const redrawCursor =
    !partialResult.hadControl || partialResult.cursorColumn === nextPartialLine.length
      ? null
      : { rowFromEnd: 0, column: partialResult.cursorColumn }
  return {
    lines,
    partialLine: retainedPartial,
    redrawCursor,
    truncated:
      previousPartialWasCapped ||
      omittedNew > 0 ||
      nextPartialLine.length > MAX_TAIL_PARTIAL_CHARS ||
      capTruncated,
    newCompleteLines,
    newlyCompletedLines
  }
}

function legacyAppendTranscript(
  previousLines: string[],
  previousCharacters: number,
  newlyCompletedLines: string[],
  newCompleteLineCount: number
) {
  if (newCompleteLineCount === 0) {
    return { lines: previousLines, characters: previousCharacters, truncated: false }
  }
  const omitted = Math.max(0, newCompleteLineCount - newlyCompletedLines.length)
  let lines = omitted > 0 ? [...newlyCompletedLines] : [...previousLines, ...newlyCompletedLines]
  const lineDrop = Math.max(0, lines.length - MAX_TAIL_LINES)
  if (lineDrop > 0) {
    lines = lines.slice(lineDrop)
  }
  let characters = lines.reduce((sum, l) => sum + l.length, 0)
  let charDrop = 0
  while (charDrop < lines.length && characters > MAX_TAIL_CHARS) {
    characters -= lines[charDrop]!.length
    charDrop += 1
  }
  if (charDrop > 0) {
    lines = lines.slice(charDrop)
  }
  return { lines, characters, truncated: omitted > 0 || lineDrop > 0 || charDrop > 0 }
}

function legacyBuildPreview(lines: string[], partialLine: string): string {
  const previewLines: string[] = []
  const collect = (line: string): void => {
    const trimmed = line.trim()
    if (trimmed.length > 0) {
      previewLines.push(trimmed)
    }
  }
  if (partialLine.length > 0) {
    collect(partialLine)
  }
  for (let i = lines.length - 1; i >= 0 && previewLines.length < MAX_PREVIEW_LINES; i -= 1) {
    collect(lines[i]!)
  }
  previewLines.reverse()
  return sliceTailAtCodeUnitLimit(previewLines.join('\n'), MAX_PREVIEW_CHARS)
}

// ============================================================================
// Adversarial + realistic corpus covering every escape, control, and cap edge.
// ============================================================================

function buildDifferentialCorpus(): string {
  const parts: string[] = []
  for (let i = 0; i < MAX_TAIL_LINES + 350; i += 1) {
    if (i % 40 === 0) {
      parts.push(`${ESC}]0;agent ⠋ step ${i}\u0007`)
    }
    if (i === 500 || i === MAX_TAIL_LINES + 250) {
      parts.push(`Update available! Press Enter to continue.\r\n`)
    } else if (i === MAX_TAIL_LINES + 100) {
      parts.push(`${ESC}[2A${ESC}[2Krewritten row A\r\n${ESC}[0Krewritten row B${ESC}[3DXYZ\r\n`)
    } else if (i === MAX_TAIL_LINES + 150) {
      // Malformed CSIs, C0/C1 controls, OSC ST, DCS, surrogates, CR/CR/LF, line controls, long line.
      parts.push(
        `discard\r${ESC}[Kleading-K\n` +
          `discard\r${ESC}[0Kleading-0K${ESC}[0K\n` +
          `discard\r${ESC}[1Kleading-1K\n` +
          `abc\u0008d${ESC}[2Kcleared-mid-line\n` +
          `keep-me${ESC}[2K\n` +
          `malformed ${ESC}[?25h${ESC}[>0c${ESC}[1;2;xK${ESC}[3K${ESC}[99K${ESC}[1 2Kok\r\r\n` +
          `c0-c1 \u0000\u0007\u000b\u000c\u001f\u007f\u0080\u0085\u009b\u009fend\r\n` +
          `osc-st ${ESC}]2;title${ESC}\\dcs ${ESC}P1$r${ESC}\\surrogates 🚀\ud800a\udfff漢\r\n` +
          `wide-${'z'.repeat(4200)}\r\n`
      )
    } else if (i % 7 === 0) {
      parts.push(`\r${ESC}[2K⠋ working step ${i}${ESC}[K\r\n`)
    } else if (i % 13 === 0) {
      parts.push(`${ESC}[32m[build ${String(i).padStart(6, '0')}]${ESC}[0m ok   \r\n`)
    } else {
      parts.push(`${ESC}[2m${i}${ESC}[0m log line payload alpha beta gamma\r\n`)
    }
  }
  parts.push(`trailing partial with ${ESC}[2Kfresh partial`)
  return parts.join('')
}

function splitRandom(data: string, seed: number, maxChunk: number): string[] {
  const chunks: string[] = []
  let state = seed >>> 0
  let offset = 0
  while (offset < data.length) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const len = 1 + (state % maxChunk)
    chunks.push(data.slice(offset, offset + len))
    offset += len
  }
  return chunks
}

function assertRingInternalInvariants(ring: TerminalLineRing, partialLine: string): void {
  const materialized = ring.toArray()
  expect(ring.length).toBe(materialized.length)
  expect(ring.totalChars).toBe(materialized.reduce((sum, line) => sum + line.length, 0))
  const sentinel = terminalWaitBlockedSentinelRe()
  const recomputedMatches: number[] = []
  for (let i = 0; i < materialized.length; i += 1) {
    if (sentinel.test(materialized[i]!)) {
      recomputedMatches.push(i)
    }
  }
  expect(getTerminalTailSentinelMatches(ring)).toEqual(recomputedMatches)
  expect(tailMayContainBlockedSignal(ring)).toBe(recomputedMatches.length > 0)
  const expectedPreview = legacyBuildPreview(materialized, partialLine)
  expect(buildPreview(ring, partialLine)).toBe(expectedPreview)
  const lazyRecord: {
    tailBuffer: TerminalLineRing
    tailPartialLine: string
    tailPreview: string | null
  } = { tailBuffer: ring, tailPartialLine: partialLine, tailPreview: null }
  expect(readTerminalTailPreview(lazyRecord)).toBe(expectedPreview)
}

describe('terminal tail ring differential equivalence and safety guards', () => {
  it('keeps spaces and tabs inside a line regardless of where writes end', () => {
    const first = appendNormalizedToTailBuffer(EMPTY_TAIL_LINE_RING, '', 'Build status: ')
    const read = (partialLine: string) =>
      readTerminalTail({
        handle: 'terminal',
        status: 'running',
        previewLines: [],
        completedLines: [],
        partialLine,
        completedLineCount: 0,
        bufferTruncated: false
      })
    expect(read(first.partialLine).tail).toEqual(['Build status:'])

    const second = appendNormalizedToTailBuffer(first.lines, first.partialLine, '\t')
    const third = appendNormalizedToTailBuffer(second.lines, second.partialLine, 'OK \n')
    expect(third.newlyCompletedLines).toEqual(['Build status: \tOK'])

    const indented = appendNormalizedToTailBuffer(EMPTY_TAIL_LINE_RING, '', '  ')
    expect(read(indented.partialLine).tail).toEqual([])
    const completed = appendNormalizedToTailBuffer(indented.lines, indented.partialLine, 'item\n')
    expect(completed.newlyCompletedLines).toEqual(['  item'])

    const redraw = appendNormalizedToTailBuffer(
      EMPTY_TAIL_LINE_RING,
      '',
      'old\n\u001b[1A\r\u001b[2KBuild status: '
    )
    const redrawn = appendNormalizedToTailBuffer(
      redraw.lines,
      redraw.partialLine,
      'OK\n',
      redraw.redrawCursor
    )
    expect(redrawn.newlyCompletedLines).toEqual(['Build status: OK'])
  })

  it('preserves visible content when a partial write contains excess trailing padding', () => {
    const first = appendNormalizedToTailBuffer(
      EMPTY_TAIL_LINE_RING,
      '',
      `status${' '.repeat(MAX_TAIL_PARTIAL_CHARS + 1)}`
    )
    expect(first.partialLine.length).toBe(MAX_TAIL_PARTIAL_CHARS)
    expect(first.truncated).toBe(false)
    const completed = appendNormalizedToTailBuffer(first.lines, first.partialLine, 'OK\n')
    expect(completed.newlyCompletedLines).toEqual([
      `status${' '.repeat(MAX_TAIL_PARTIAL_CHARS - 'status'.length)}OK`
    ])
  })

  it('is bit-identical to the frozen legacy pipeline over randomized and boundary chunk splits', () => {
    const corpus = buildDifferentialCorpus()
    // Extract a dense slice around the malformed CSI / C1 / OSC / surrogate / redraw region for tiny byte splits.
    const adversarialStart = corpus.indexOf(`${ESC}[2A`) - 200
    const adversarialSlice = corpus.slice(
      Math.max(0, adversarialStart),
      Math.max(0, adversarialStart) + 10_000
    )
    const splitSets: [string, string[]][] = [
      ['tiny-random', splitRandom(adversarialSlice, 0x12345678, 17)],
      ['med-random', splitRandom(corpus, 0x5eed1234, 640)],
      ['large-random', splitRandom(corpus, 0x9e3779b9, 4096)]
    ]

    for (const [label, chunks] of splitSets) {
      let oldLines: string[] = []
      let oldPartial = ''
      let oldPending = ''
      let oldRedraw: RetainedTailRedrawCursor | null = null
      let oldTx: string[] = []
      let oldTxChars = 0
      let oldLinesTotal = 0
      let oldTruncated = false

      const owner = {}
      let newLines: TerminalLineRing = EMPTY_TAIL_LINE_RING
      let newPartial = ''
      let newPending = ''
      let newRedraw: RetainedTailRedrawCursor | null = null
      let newTx: TerminalLineRing = EMPTY_TRANSCRIPT_LINE_RING
      let newTxChars = 0
      let newLinesTotal = 0
      let newTruncated = false

      const scansBefore = getTerminalTailSentinelFullScanCount()
      const checkStride = Math.max(1, Math.floor(chunks.length / 25))

      for (let i = 0; i < chunks.length; i += 1) {
        const chunk = chunks[i]!
        const oldNorm = legacyNormalizeTerminalChunk(chunk, oldPending)
        const newNorm = normalizeTerminalChunk(chunk, newPending)
        expect(newNorm.text, `${label}#${i} norm.text`).toBe(oldNorm.text)
        expect(newNorm.pendingAnsi, `${label}#${i} norm.pendingAnsi`).toBe(oldNorm.pendingAnsi)
        oldPending = oldNorm.pendingAnsi
        newPending = newNorm.pendingAnsi

        const oldTail = legacyAppendTail(oldLines, oldPartial, oldNorm.text, oldRedraw)
        const newTail = appendNormalizedToTailBuffer(
          newLines,
          newPartial,
          newNorm.text,
          newRedraw,
          newNorm.hasVerticalControl,
          owner
        )
        oldLines = oldTail.lines
        oldPartial = oldTail.partialLine
        oldRedraw = oldTail.redrawCursor
        newLines = newTail.lines
        newPartial = newTail.partialLine
        newRedraw = newTail.redrawCursor

        const oldTr = legacyAppendTranscript(
          oldTx,
          oldTxChars,
          oldTail.newlyCompletedLines,
          oldTail.newCompleteLines
        )
        const newTr = appendCompletedTerminalTranscript(
          newTx,
          newTxChars,
          newTail.newlyCompletedLines,
          newTail.newCompleteLines,
          owner
        )
        oldTx = oldTr.lines
        oldTxChars = oldTr.characters
        newTx = newTr.lines
        newTxChars = newTr.characters
        oldLinesTotal += oldTail.newCompleteLines
        newLinesTotal += newTail.newCompleteLines
        oldTruncated = oldTruncated || oldTail.truncated || oldTr.truncated
        newTruncated = newTruncated || newTail.truncated || newTr.truncated

        expect(newTail.partialLine, `${label}#${i} partial`).toBe(oldTail.partialLine)
        expect(newTail.redrawCursor, `${label}#${i} redraw`).toEqual(oldTail.redrawCursor)
        expect(newTail.truncated, `${label}#${i} tail.truncated`).toBe(oldTail.truncated)
        expect(newTail.newCompleteLines, `${label}#${i} newCompleteLines`).toBe(
          oldTail.newCompleteLines
        )
        expect(newTail.newlyCompletedLines, `${label}#${i} newlyCompleted`).toEqual(
          oldTail.newlyCompletedLines
        )
        expect(newTr.characters, `${label}#${i} tx.chars`).toBe(oldTr.characters)
        expect(newTr.truncated, `${label}#${i} tx.truncated`).toBe(oldTr.truncated)

        if (i % checkStride === 0 || i === chunks.length - 1) {
          expect(newLines.toArray(), `${label}#${i} lines`).toEqual(oldLines)
          expect(newTx.toArray(), `${label}#${i} tx`).toEqual(oldTx)
          assertRingInternalInvariants(newLines, newPartial)
        }
      }

      expect(getTerminalTailSentinelFullScanCount()).toBe(scansBefore)

      const readArgs = (
        previewLines: TerminalLineRing | string[],
        completedLines: TerminalLineRing | string[]
      ) => ({
        handle: 'h',
        status: 'running' as const,
        previewLines,
        completedLines,
        partialLine: newPartial,
        completedLineCount: newLinesTotal,
        bufferTruncated: newTruncated
      })
      expect(readTerminalTail(readArgs(newLines, newTx))).toEqual(
        readTerminalTail(readArgs(oldLines, oldTx))
      )
      const cursor = Math.max(0, oldLinesTotal - 50)
      expect(readTerminalTail({ ...readArgs(newLines, newTx), cursor, limit: 25 })).toEqual(
        readTerminalTail({ ...readArgs(oldLines, oldTx), cursor, limit: 25 })
      )
      expect(terminalLastOutput({ tailBuffer: newLines, tailPartialLine: newPartial }, 15)).toBe(
        terminalLastOutput({ tailBuffer: oldLines, tailPartialLine: oldPartial }, 15)
      )

      const oldPreview = legacyBuildPreview(oldLines, oldPartial)
      expect(buildTerminalWaitText(newLines, newPartial, () => oldPreview)).toBe(
        buildTerminalWaitText(oldLines, oldPartial, oldPreview)
      )
      expect(computeTerminalTailWaitState(newLines, newPartial, () => oldPreview)).toEqual(
        computeTerminalTailWaitState(oldLines, oldPartial, oldPreview)
      )
    }
  })

  it('matches legacy line controls, untrimmed redraws, cap overflows, and enforces aliasing guards', () => {
    // Line-control fast path vs legacy slow path.
    for (const input of [
      '',
      'plain',
      'old\rnew',
      `\r${ESC}[2Kspinner 1`,
      `\r${ESC}[0Kspinner 2${ESC}[0K`,
      `\r${ESC}[Kspinner 3${ESC}[K`,
      `\r${ESC}[1Kspinner 4`,
      `\r${ESC}[2Kspinner 5${ESC}[2K`,
      `text${ESC}[K`,
      `text${ESC}[0K`,
      `text${ESC}[2K`,
      `\r${ESC}[2Kabc\u0008d`,
      `\r${ESC}[3Kkeep-invalid`
    ]) {
      expect(applyTerminalLineControls(input), JSON.stringify(input)).toEqual(
        legacyApplyLineControls(input)
      )
    }

    // Untrimmed prefix + windowed vertical redraw matches legacy unwindowed finalization.
    const seededLines = Array.from({ length: 40 }, (_, i) => `row ${i}   \t`)
    const ring = createLineRingFromLines(seededLines)
    expect(ring.rightTrimmed).toBe(false)
    const redrawChunk = `${ESC}[2A${ESC}[2Kreplaced\n`
    const oldRedraw = legacyAppendTail(seededLines, '', redrawChunk, null)
    const newRedraw = appendNormalizedToTailBuffer(ring, '', redrawChunk, null, true)
    expect(newRedraw.lines.toArray()).toEqual(oldRedraw.lines)
    expect(newRedraw.lines.rightTrimmed).toBe(true)
    assertRingInternalInvariants(newRedraw.lines, newRedraw.partialLine)

    // Single-chunk line-cap overflow (> MAX_TAIL_LINES) and partial-only char-cap overflow.
    const burst = `${Array.from({ length: MAX_TAIL_LINES + 250 }, (_, i) => `burst-${i}`).join('\n')}\n`
    const oldBurst = legacyAppendTail(oldRedraw.lines, '', burst, null)
    const newBurst = appendNormalizedToTailBuffer(newRedraw.lines, '', burst, null, false)
    expect(newBurst.lines.toArray()).toEqual(oldBurst.lines)
    expect(newBurst.truncated).toBe(oldBurst.truncated)
    assertRingInternalInvariants(newBurst.lines, newBurst.partialLine)

    // Empty-replacement replaceSuffix still enforces maxLines.
    const capped = createLineRingFromLines(['a', 'b', 'c'])
    expect(capped.replaceSuffix(3, [], 2, MAX_TAIL_CHARS, null)).toBe(true)
    expect(capped.toArray()).toEqual(['b', 'c'])

    // Aliasing guard: mutating a ring owned by pty under another record fails loudly until detached.
    expect(() => EMPTY_TAIL_LINE_RING.append(['x'], MAX_TAIL_LINES, MAX_TAIL_CHARS, 0)).toThrow()
    const ptyRec = {
      tailBuffer: EMPTY_TAIL_LINE_RING,
      tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING
    }
    const ptyStep = appendNormalizedToTailBuffer(
      ptyRec.tailBuffer,
      '',
      'alpha\n',
      null,
      false,
      ptyRec
    )
    const ptyTxStep = appendCompletedTerminalTranscript(
      ptyRec.tailTranscriptBuffer,
      0,
      ptyStep.newlyCompletedLines,
      ptyStep.newCompleteLines,
      ptyRec
    )
    ptyRec.tailBuffer = ptyStep.lines
    ptyRec.tailTranscriptBuffer = ptyTxStep.lines

    const leafRec = {
      tailBuffer: ptyRec.tailBuffer,
      tailTranscriptBuffer: ptyRec.tailTranscriptBuffer
    }
    expect(
      tailStateMatches(leafRec.tailBuffer, leafRec.tailTranscriptBuffer, '', '', null, false, 1, {
        lines: ptyRec.tailBuffer,
        transcriptLines: ptyRec.tailTranscriptBuffer,
        partialLine: '',
        pendingAnsi: '',
        redrawCursor: null,
        truncated: false,
        linesTotal: 1
      })
    ).toBe(true)
    expect(() =>
      appendNormalizedToTailBuffer(leafRec.tailBuffer, '', 'beta\n', null, false, leafRec)
    ).toThrow(/Aliased TerminalLineRing mutation/)
    expect(() =>
      appendCompletedTerminalTranscript(leafRec.tailTranscriptBuffer, 5, ['beta'], 1, leafRec)
    ).toThrow(/Aliased TerminalLineRing mutation/)

    detachSharedTailRings(leafRec, ptyRec)
    ensureOwnedTailRings(leafRec)
    const leafStep = appendNormalizedToTailBuffer(
      leafRec.tailBuffer,
      '',
      'beta\n',
      null,
      false,
      leafRec
    )
    expect(leafStep.lines.toArray()).toEqual(['alpha', 'beta'])
    expect(ptyRec.tailBuffer.toArray()).toEqual(['alpha'])

    // Windowed multiline redraw must not evict middle suffix lines while retaining older prefix rows.
    const prefixRows = Array.from({ length: 11 }, () => 'a'.repeat(50))
    const middleRow = 'x'.repeat(1000)
    const tailRows = Array.from({ length: 8 }, () => 'b'.repeat(10))
    const initialRows = [...prefixRows, middleRow, ...tailRows]
    // Middle row + rewritten row overflow the cap by one char; prefix + kept tail + rewritten row fit.
    const overflowChunk = `\u001b[1A${'c'.repeat(MAX_TAIL_CHARS - middleRow.length + 1)}\n`
    const windowedResult = appendNormalizedToTailBuffer(
      createLineRingFromLines(initialRows),
      '',
      overflowChunk,
      null
    )
    const referenceResult = appendNormalizedToMultilineTailBufferUnwindowed(
      initialRows,
      '',
      overflowChunk,
      false,
      null
    )
    expect(windowedResult.lines.toArray()).toEqual(referenceResult.lines)
    expect(windowedResult.truncated).toBe(referenceResult.truncated)
    expect(windowedResult.partialLine).toBe(referenceResult.partialLine)
    expect(windowedResult.redrawCursor).toEqual(referenceResult.redrawCursor)

    // Scratch buffer copier preserves lone surrogates and CJK code units byte-for-byte.
    const probe = `\ud800hello\udfff\u0000\u6f22${'x'.repeat(30)}`
    expect(ownRetainedString(probe)).toBe(probe)
  })
})

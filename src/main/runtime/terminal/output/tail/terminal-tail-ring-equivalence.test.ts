import { describe, expect, it } from 'vitest'
import { terminalWaitBlockedSentinelRe } from '../../../agent-state-rules/blocked-text-layer'
import { ownRetainedString } from '../../../../../shared/text/own-retained-string'
import {
  containsTerminalVerticalLineControl,
  hasCanonicalNumericCsiParams,
  normalizeTerminalChunk,
  parseAnsiControlSequence
} from '../terminal-ansi-normalization'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING,
  TerminalLineRing
} from './terminal-line-ring'
import { appendNormalizedToTailBuffer } from './terminal-tail-buffer'
import {
  applyTerminalLineControls,
  clampTerminalPreviewCursor,
  trimTerminalLineRight
} from './terminal-tail-line-controls'
import { MAX_TAIL_CHARS, MAX_TAIL_LINES, MAX_TAIL_PARTIAL_CHARS } from './terminal-tail-limits'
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
  readTerminalTailPreview,
  tailStateMatches
} from './terminal-tail-state'
import {
  buildTerminalWaitText,
  computeTerminalTailWaitState
} from '../../wait/terminal-wait-tail-state'

const ESC = '\u001b'

/** Independent slow reference implementation of applyTerminalLineControls (always builds chars[]). */
function referenceApplyLineControls(line: string): {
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
  for (let index = 0; index < latestRedraw.length; index += 1) {
    const char = latestRedraw[index]!
    if (char === '\u0008') {
      if (cursor > 0) {
        cursor -= 1
      }
    } else if (char === '\u001b') {
      const parsed = parseAnsiControlSequence(latestRedraw, index)
      if (!parsed) {
        continue
      }
      index = parsed.endIndex
      if (parsed.kind !== 'csi' || !hasCanonicalNumericCsiParams(parsed.params)) {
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

/** Independent array-based reference tail step (no ring, no windowing, no fast paths). */
function referenceStepTail(
  prevLines: string[],
  prevPartial: string,
  normalizedChunk: string,
  prevRedraw: RetainedTailRedrawCursor | null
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
      lines: prevLines,
      partialLine: prevPartial,
      redrawCursor: prevRedraw,
      truncated: false,
      newCompleteLines: 0,
      newlyCompletedLines: []
    }
  }
  const previousPartialWasCapped = prevPartial.length > MAX_TAIL_PARTIAL_CHARS
  const boundedPrevPartial = prevPartial.slice(-MAX_TAIL_PARTIAL_CHARS)
  const combined = `${boundedPrevPartial}${normalizedChunk}`
  if (prevRedraw || containsTerminalVerticalLineControl(combined)) {
    return appendNormalizedToMultilineTailBufferUnwindowed(
      prevLines,
      boundedPrevPartial,
      normalizedChunk,
      previousPartialWasCapped,
      prevRedraw
    )
  }
  const rawParts = combined.split('\n')
  const newCompleteLines = rawParts.length - 1
  const rawComplete = rawParts.slice(
    Math.max(0, newCompleteLines - MAX_TAIL_LINES),
    newCompleteLines
  )
  const partialSeg = rawParts.at(-1)!

  const processed: string[] = []
  let pieceChars = 0
  for (let i = rawComplete.length - 1; i >= 0; i -= 1) {
    const line = referenceApplyLineControls(rawComplete[i]!).text
    processed.push(line)
    pieceChars += line.length
    if (pieceChars > MAX_TAIL_CHARS) {
      break
    }
  }
  processed.reverse()
  const newlyCompletedLines = processed.map(trimTerminalLineRight)

  const partialResult = referenceApplyLineControls(partialSeg)
  const nextPartialLine = trimTerminalLineRight(partialResult.text)
  const retainedPartial = nextPartialLine.slice(-MAX_TAIL_PARTIAL_CHARS)
  const omittedNew = newCompleteLines - processed.length

  const carriesPrev = newCompleteLines === 0 || omittedNew === 0
  let lines = carriesPrev ? [...prevLines, ...newlyCompletedLines] : [...newlyCompletedLines]
  let capTruncated = false
  if (lines.length > MAX_TAIL_LINES) {
    lines = lines.slice(lines.length - MAX_TAIL_LINES)
    capTruncated = true
  }
  if (newCompleteLines > 0 || retainedPartial.length > prevPartial.length) {
    let totalChars = lines.reduce((sum, l) => sum + l.length, 0)
    let drop = 0
    while (drop < lines.length && totalChars > MAX_TAIL_CHARS - retainedPartial.length) {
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

function referenceStepTranscript(
  prevLines: string[],
  newlyCompleted: string[],
  newCount: number
): { lines: string[]; characters: number; truncated: boolean } {
  if (newCount === 0) {
    return {
      lines: prevLines,
      characters: prevLines.reduce((s, l) => s + l.length, 0),
      truncated: false
    }
  }
  const omitted = Math.max(0, newCount - newlyCompleted.length)
  let lines = omitted > 0 ? [...newlyCompleted] : [...prevLines, ...newlyCompleted]
  let drop = Math.max(0, lines.length - MAX_TAIL_LINES)
  if (drop > 0) {
    lines = lines.slice(drop)
  }
  let chars = lines.reduce((s, l) => s + l.length, 0)
  let charDrop = 0
  while (charDrop < lines.length && chars > MAX_TAIL_CHARS) {
    chars -= lines[charDrop]!.length
    charDrop += 1
  }
  if (charDrop > 0) {
    lines = lines.slice(charDrop)
  }
  return {
    lines,
    characters: chars,
    truncated: omitted > 0 || drop > 0 || charDrop > 0
  }
}

/** Mixed corpus covering logs, SGR colors, OSC titles, CR/CSI-K spinners, backspaces, CUU redraws, sentinels, and cap wraps. */
function buildSyntheticMixedCorpus(): string {
  const parts: string[] = []
  for (let i = 0; i < MAX_TAIL_LINES + 350; i += 1) {
    if (i % 40 === 0) {
      parts.push(`${ESC}]0;agent ⠋ step ${i}\u0007`)
    }
    if (i === 500 || i === MAX_TAIL_LINES + 250) {
      parts.push(`Update available! Press Enter to continue.\r\n`)
    } else if (i === MAX_TAIL_LINES + 100) {
      // Windowed vertical cursor-up redraw overwriting 2 lines with erase-line and cursor moves.
      parts.push(`${ESC}[2A${ESC}[2Krewritten row A\r\n${ESC}[0Krewritten row B${ESC}[3DXYZ\r\n`)
    } else if (i === MAX_TAIL_LINES + 150) {
      // Line controls exercising leading ESC[K, ESC[0K, ESC[1K, ESC[2K, trailing ESC[0K, and backspace.
      parts.push(
        `discard\r${ESC}[Kleading-K\n` +
          `discard\r${ESC}[0Kleading-0K${ESC}[0K\n` +
          `discard\r${ESC}[1Kleading-1K\n` +
          `abc\u0008d${ESC}[2Kcleared-mid-line\n` +
          `keep-me${ESC}[2K\n`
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

function splitAtSize(data: string, size: number): string[] {
  const chunks: string[] = []
  for (let offset = 0; offset < data.length; offset += size) {
    chunks.push(data.slice(offset, offset + size))
  }
  return chunks
}

function splitRandomDeterministic(data: string, seed: number): string[] {
  const chunks: string[] = []
  let state = seed >>> 0
  let offset = 0
  while (offset < data.length) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const len = 1 + (state % 640)
    chunks.push(data.slice(offset, offset + len))
    offset += len
  }
  return chunks
}

function assertRingInternalInvariants(ring: TerminalLineRing, partialLine: string): void {
  const materialized = ring.toArray()
  expect(ring.length).toBe(materialized.length)
  // Full-recompute check for totalChars cache.
  const recomputedChars = materialized.reduce((sum, line) => sum + line.length, 0)
  expect(ring.totalChars).toBe(recomputedChars)
  // Full-recompute check for inline sentinel index cache.
  const sentinel = terminalWaitBlockedSentinelRe()
  const recomputedMatches: number[] = []
  for (let i = 0; i < materialized.length; i += 1) {
    if (sentinel.test(materialized[i]!)) {
      recomputedMatches.push(i)
    }
  }
  expect(getTerminalTailSentinelMatches(ring)).toEqual(recomputedMatches)
  expect(tailMayContainBlockedSignal(ring)).toBe(recomputedMatches.length > 0)
  // Full-recompute check for lazy preview cache.
  const expectedPreview = buildPreview(materialized, partialLine)
  expect(buildPreview(ring, partialLine)).toBe(expectedPreview)
  const lazyRecord: {
    tailBuffer: TerminalLineRing
    tailPartialLine: string
    tailPreview: string | null
  } = {
    tailBuffer: ring,
    tailPartialLine: partialLine,
    tailPreview: null
  }
  expect(readTerminalTailPreview(lazyRecord)).toBe(expectedPreview)
  expect(lazyRecord.tailPreview).toBe(expectedPreview)
}

describe('terminal tail ring equivalence and invariants', () => {
  it('matches the reference array implementation across chunk splits and satisfies full-recompute checks', () => {
    const corpus = buildSyntheticMixedCorpus()
    const splitSets: [string, string[]][] = [
      ['size=13', splitAtSize(corpus.slice(0, 6_000), 13)],
      ['size=130', splitAtSize(corpus, 130)],
      ['size=520', splitAtSize(corpus, 520)],
      ['size=2080', splitAtSize(corpus, 2080)],
      ['random', splitRandomDeterministic(corpus, 0x5eed1234)]
    ]

    for (const [label, chunks] of splitSets) {
      let refLines: string[] = []
      let refPartial = ''
      let refPending = ''
      let refRedraw: RetainedTailRedrawCursor | null = null
      let refTx: string[] = []
      let refLinesTotal = 0
      let refTruncated = false

      let ringLines: TerminalLineRing = EMPTY_TAIL_LINE_RING
      let ringPartial = ''
      let ringPending = ''
      let ringRedraw: RetainedTailRedrawCursor | null = null
      let ringTx: TerminalLineRing = EMPTY_TRANSCRIPT_LINE_RING
      let ringTxChars = 0
      let ringLinesTotal = 0
      let ringTruncated = false

      const scansBefore = getTerminalTailSentinelFullScanCount()
      const checkStride = Math.max(1, Math.floor(chunks.length / 25))

      for (let i = 0; i < chunks.length; i += 1) {
        const chunk = chunks[i]!
        const refNorm = normalizeTerminalChunk(chunk, refPending)
        const ringNorm = normalizeTerminalChunk(chunk, ringPending)
        expect(ringNorm.text, `${label}#${i} norm.text`).toBe(refNorm.text)
        expect(ringNorm.pendingAnsi, `${label}#${i} norm.pendingAnsi`).toBe(refNorm.pendingAnsi)
        refPending = refNorm.pendingAnsi
        ringPending = ringNorm.pendingAnsi

        const refTail = referenceStepTail(refLines, refPartial, refNorm.text, refRedraw)
        const ringTail = appendNormalizedToTailBuffer(
          ringLines,
          ringPartial,
          ringNorm.text,
          ringRedraw,
          ringNorm.hasVerticalControl
        )
        refLines = refTail.lines
        refPartial = refTail.partialLine
        refRedraw = refTail.redrawCursor
        ringLines = ringTail.lines
        ringPartial = ringTail.partialLine
        ringRedraw = ringTail.redrawCursor

        const refTr = referenceStepTranscript(
          refTx,
          refTail.newlyCompletedLines,
          refTail.newCompleteLines
        )
        const ringTr = appendCompletedTerminalTranscript(
          ringTx,
          ringTxChars,
          ringTail.newlyCompletedLines,
          ringTail.newCompleteLines
        )
        refTx = refTr.lines
        ringTx = ringTr.lines
        ringTxChars = ringTr.characters
        refLinesTotal += refTail.newCompleteLines
        ringLinesTotal += ringTail.newCompleteLines
        refTruncated = refTruncated || refTail.truncated || refTr.truncated
        ringTruncated = ringTruncated || ringTail.truncated || ringTr.truncated

        expect(ringTail.partialLine, `${label}#${i} partial`).toBe(refTail.partialLine)
        expect(ringTail.redrawCursor, `${label}#${i} redraw`).toEqual(refTail.redrawCursor)
        expect(ringTail.truncated, `${label}#${i} tail.truncated`).toBe(refTail.truncated)
        expect(ringTail.newCompleteLines, `${label}#${i} newCompleteLines`).toBe(
          refTail.newCompleteLines
        )
        expect(ringTail.newlyCompletedLines, `${label}#${i} newlyCompleted`).toEqual(
          refTail.newlyCompletedLines
        )
        expect(ringTr.characters, `${label}#${i} tx.chars`).toBe(refTr.characters)
        expect(ringTr.truncated, `${label}#${i} tx.truncated`).toBe(refTr.truncated)

        if (i % checkStride === 0 || i === chunks.length - 1) {
          expect(ringLines.toArray(), `${label}#${i} lines`).toEqual(refLines)
          expect(ringTx.toArray(), `${label}#${i} tx`).toEqual(refTx)
          assertRingInternalInvariants(ringLines, ringPartial)
        }
      }

      // Sentinel maintenance must stay incremental with zero full scans across the whole stream.
      expect(getTerminalTailSentinelFullScanCount()).toBe(scansBefore)

      // Read pagination, last output, and wait text must match the array path identically.
      const ringRead = readTerminalTail({
        handle: 'h',
        status: 'running',
        previewLines: ringLines,
        completedLines: ringTx,
        partialLine: ringPartial,
        completedLineCount: ringLinesTotal,
        bufferTruncated: ringTruncated
      })
      const refRead = readTerminalTail({
        handle: 'h',
        status: 'running',
        previewLines: refLines,
        completedLines: refTx,
        partialLine: refPartial,
        completedLineCount: refLinesTotal,
        bufferTruncated: refTruncated
      })
      expect(ringRead).toEqual(refRead)

      const cursor = Math.max(0, refLinesTotal - 50)
      expect(
        readTerminalTail({
          handle: 'h',
          status: 'running',
          previewLines: ringLines,
          completedLines: ringTx,
          partialLine: ringPartial,
          completedLineCount: ringLinesTotal,
          bufferTruncated: ringTruncated,
          cursor,
          limit: 25
        })
      ).toEqual(
        readTerminalTail({
          handle: 'h',
          status: 'running',
          previewLines: refLines,
          completedLines: refTx,
          partialLine: refPartial,
          completedLineCount: refLinesTotal,
          bufferTruncated: refTruncated,
          cursor,
          limit: 25
        })
      )

      expect(terminalLastOutput({ tailBuffer: ringLines, tailPartialLine: ringPartial }, 15)).toBe(
        terminalLastOutput({ tailBuffer: refLines, tailPartialLine: refPartial }, 15)
      )

      const refPreview = buildPreview(refLines, refPartial)
      expect(buildTerminalWaitText(ringLines, ringPartial, () => refPreview)).toBe(
        buildTerminalWaitText(refLines, refPartial, refPreview)
      )
      expect(computeTerminalTailWaitState(ringLines, ringPartial, () => refPreview)).toEqual(
        computeTerminalTailWaitState(refLines, refPartial, refPreview)
      )
    }
  })

  it('matches the reference line-control slow path on leading/trailing ESC[K edge cases', () => {
    const cases = [
      '',
      'plain text',
      'old\rnew',
      `\r${ESC}[2Kspinner 1`,
      `\r${ESC}[0Kspinner 2`,
      `\r${ESC}[Kspinner 3`,
      `\r${ESC}[1Kspinner 4`,
      `\r${ESC}[2Kspinner 5${ESC}[K`,
      `\r${ESC}[2Kspinner 6${ESC}[0K`,
      `\r${ESC}[2Kspinner 7${ESC}[2K`,
      `\r${ESC}[2Kspinner 8${ESC}[1K`,
      `text${ESC}[K`,
      `text${ESC}[0K`,
      `text${ESC}[2K`,
      `text${ESC}[1K`,
      `\r${ESC}[2Kabc\u0008d`,
      `\r${ESC}[2Kabc${ESC}[2Dxy`,
      `\r${ESC}[3Kkeep-invalid-mode`,
      `\r${ESC}[2;5Kwith-second-param`
    ]
    for (const input of cases) {
      expect(applyTerminalLineControls(input), JSON.stringify(input)).toEqual(
        referenceApplyLineControls(input)
      )
    }
  })

  it('isolates cloned rings, guards the shared empty ring, and preserves explicit previews lazily', () => {
    expect(() => EMPTY_TAIL_LINE_RING.append(['x'], MAX_TAIL_LINES, MAX_TAIL_CHARS, 0)).toThrow()

    const first = appendNormalizedToTailBuffer(EMPTY_TAIL_LINE_RING, '', 'alpha\nbeta\n', null)
    const cloned = first.lines.clone()
    expect(
      tailStateMatches(cloned, EMPTY_TRANSCRIPT_LINE_RING, '', '', null, false, 2, {
        lines: first.lines,
        transcriptLines: EMPTY_TRANSCRIPT_LINE_RING,
        partialLine: '',
        pendingAnsi: '',
        redrawCursor: null,
        truncated: false,
        linesTotal: 2
      })
    ).toBe(true)

    appendNormalizedToTailBuffer(first.lines, '', 'gamma\n', null)
    expect(first.lines.toArray()).toEqual(['alpha', 'beta', 'gamma'])
    expect(cloned.toArray()).toEqual(['alpha', 'beta'])

    // Lazy preview computes only when null, and explicit fallback preview survives empty rings.
    const lazy: {
      tailBuffer: TerminalLineRing
      tailPartialLine: string
      tailPreview: string | null
    } = {
      tailBuffer: first.lines,
      tailPartialLine: 'delta',
      tailPreview: null
    }
    expect(readTerminalTailPreview(lazy)).toBe('alpha\nbeta\ngamma\ndelta')
    const pruned = {
      tailBuffer: EMPTY_TAIL_LINE_RING,
      tailPartialLine: '',
      tailPreview: lazy.tailPreview
    }
    expect(readTerminalTailPreview(pruned)).toBe('alpha\nbeta\ngamma\ndelta')

    // Scratch buffer copier preserves lone surrogates and CJK code units byte-for-byte.
    const probe = `\ud800hello\udfff\u0000\u6f22${'x'.repeat(30)}`
    expect(ownRetainedString(probe)).toBe(probe)

    // Empty-replacement replaceSuffix still enforces maxLines.
    const capped = TerminalLineRing.fromLines(['a', 'b', 'c'])
    expect(capped.replaceSuffix(3, [], 2, MAX_TAIL_CHARS, null)).toBe(true)
    expect(capped.toArray()).toEqual(['b', 'c'])
  })

  it('matches reference behavior on untrimmed-prefix windowed redraws and single-chunk cap overflows', () => {
    // 1. Untrimmed prefix rows followed by a windowed vertical redraw must right-trim prefix like unwindowed finalization.
    const seededLines = Array.from({ length: 40 }, (_, i) => `row ${i}   \t`)
    const ring = TerminalLineRing.fromLines(seededLines)
    expect(ring.rightTrimmed).toBe(false)
    const redrawChunk = `${ESC}[2A${ESC}[2Kreplaced\n`
    const refRedraw = referenceStepTail(seededLines, '', redrawChunk, null)
    const ringRedraw = appendNormalizedToTailBuffer(ring, '', redrawChunk, null, true)
    expect(ringRedraw.lines.toArray()).toEqual(refRedraw.lines)
    expect(ringRedraw.lines.rightTrimmed).toBe(true)
    assertRingInternalInvariants(ringRedraw.lines, ringRedraw.partialLine)

    // 2. Single-chunk line-cap overflow (> MAX_TAIL_LINES newlines) and char-cap overflow (> MAX_TAIL_CHARS).
    const bigLineBurst = `${Array.from({ length: MAX_TAIL_LINES + 250 }, (_, i) => `burst-${i}`).join('\n')}\n`
    const refBurst = referenceStepTail(refRedraw.lines, '', bigLineBurst, null)
    const ringBurst = appendNormalizedToTailBuffer(ringRedraw.lines, '', bigLineBurst, null, false)
    expect(ringBurst.lines.toArray()).toEqual(refBurst.lines)
    expect(ringBurst.truncated).toBe(refBurst.truncated)
    expect(ringBurst.newCompleteLines).toBe(refBurst.newCompleteLines)
    assertRingInternalInvariants(ringBurst.lines, ringBurst.partialLine)

    const refBurstTr = referenceStepTranscript(
      refRedraw.lines,
      refBurst.newlyCompletedLines,
      refBurst.newCompleteLines
    )
    const ringBurstTr = appendCompletedTerminalTranscript(
      TerminalLineRing.fromLines(refRedraw.lines),
      refRedraw.lines.reduce((s, l) => s + l.length, 0),
      ringBurst.newlyCompletedLines,
      ringBurst.newCompleteLines
    )
    expect(ringBurstTr.lines.toArray()).toEqual(refBurstTr.lines)
    expect(ringBurstTr.characters).toBe(refBurstTr.characters)
    expect(ringBurstTr.truncated).toBe(refBurstTr.truncated)

    // Char-cap overflow triggered by a growing partial line alone (0 new complete lines).
    const wideLine = `${'w'.repeat(3500)}\n`
    let refCharLines: string[] = []
    let ringCharLines: TerminalLineRing = EMPTY_TAIL_LINE_RING
    for (let i = 0; i < 80; i += 1) {
      const r1 = referenceStepTail(refCharLines, '', wideLine, null)
      const r2 = appendNormalizedToTailBuffer(ringCharLines, '', wideLine, null, false)
      refCharLines = r1.lines
      ringCharLines = r2.lines
    }
    const longPartial = 'p'.repeat(3800)
    const refPartialCap = referenceStepTail(refCharLines, '', longPartial, null)
    const ringPartialCap = appendNormalizedToTailBuffer(ringCharLines, '', longPartial, null, false)
    expect(ringPartialCap.lines.toArray()).toEqual(refPartialCap.lines)
    expect(ringPartialCap.truncated).toBe(refPartialCap.truncated)
    assertRingInternalInvariants(ringPartialCap.lines, ringPartialCap.partialLine)
  })
})

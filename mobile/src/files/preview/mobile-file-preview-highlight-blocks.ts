import {
  highlightMobileCode,
  MAX_FILE_HIGHLIGHT_CHARS,
  type MobileSyntaxTokenKind
} from '../session-documents/mobile-file-syntax'

export const PREVIEW_HIGHLIGHT_BLOCK_LINES = 64
export const MAX_SINGLE_LINE_HIGHLIGHT_CHARS = 4_000
export const WHOLE_DOC_HIGHLIGHT_BUDGET = {
  maxChars: MAX_FILE_HIGHLIGHT_CHARS,
  maxSegments: 16_000,
  trimCappedTail: true
}
const MAX_BLOCK_HIGHLIGHT_CHARS = 16_000
const MAX_BLOCK_HIGHLIGHT_SEGMENTS = 2_000
// Keep visible range well below the 128-block span cache so eviction can never livelock.
const MAX_VISIBLE_HIGHLIGHT_BLOCKS = 32

export type HighlightSpanIndex = {
  readonly startOffset: number
  readonly endOffset: number
  readonly starts: Int32Array
  readonly kinds: Uint8Array
}

export type HighlightBlockRange = { readonly startBlock: number; readonly endBlock: number }
export type PreviewHighlightScheduler = {
  setVisibleRange(range: HighlightBlockRange | null): void
  dispose(): void
}

type SchedulableDocument = {
  readonly blockCount: number
  readonly highlightable: boolean
  isBlockHighlighted(blockIndex: number): boolean
  highlightBlock(blockIndex: number): boolean
}

export function setPreviewLru<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key)
  if (map.size >= limit) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
  map.set(key, value)
}

export function buildBlockHighlightSpanIndex(
  text: string,
  lineStarts: Int32Array,
  startLine: number,
  endLine: number,
  language: string,
  tokenKindIndex: ReadonlyMap<MobileSyntaxTokenKind, number>,
  budget?: { maxChars: number; maxSegments: number; trimCappedTail?: boolean }
): HighlightSpanIndex | null {
  const lineCount = lineStarts.length
  const blockStart = lineStarts[startLine]!
  const blockEnd = endLine < lineCount ? lineStarts[endLine]! - 1 : text.length
  if (blockEnd <= blockStart) {
    return null
  }
  const maxBlockChars = budget?.maxChars ?? MAX_BLOCK_HIGHLIGHT_CHARS
  const maxBlockSegments = budget?.maxSegments ?? MAX_BLOCK_HIGHLIGHT_SEGMENTS

  const segStarts: number[] = []
  const segKinds: number[] = []
  let cursor = blockStart
  let hasNonPlain = false

  const pushSpan = (length: number, kindIndex: number): void => {
    if (length <= 0) {
      return
    }
    hasNonPlain ||= kindIndex !== 0
    if (segKinds.length === 0 || segKinds[segKinds.length - 1] !== kindIndex) {
      segStarts.push(cursor)
      segKinds.push(kindIndex)
    }
    cursor += length
  }

  const highlightSlice = (
    start: number,
    end: number,
    maxChars: number,
    maxSegs: number
  ): number => {
    const len = end - start
    if (len <= 0) {
      return 0
    }
    const slice = text.slice(start, end)
    const result =
      maxChars > 0 && maxSegs > 1 && /\S/.test(slice)
        ? highlightMobileCode(slice, language, maxChars, maxSegs)
        : null
    if (
      !result?.highlighted ||
      result.segments.length === 0 ||
      result.segments.reduce((sum, seg) => sum + seg.text.length, 0) !== len
    ) {
      pushSpan(len, 0)
      return 0
    }
    for (const seg of result.segments) {
      pushSpan(seg.text.length, tokenKindIndex.get(seg.kind) ?? 0)
    }
    return result.segments.length
  }

  let fastUsedSegs = 0
  try {
    if (blockEnd - blockStart <= maxBlockChars) {
      fastUsedSegs = highlightSlice(blockStart, blockEnd, maxBlockChars, maxBlockSegments)
    } else {
      // Isolate oversized lines so one 200 KB line never stalls lowlight or starves normal neighbors.
      let remainingChars = maxBlockChars
      let remainingSegments = maxBlockSegments
      let runStart = -1
      let runEnd = -1

      const consumeSlice = (start: number, end: number, charLimit: number): void => {
        pushSpan(start - cursor, 0)
        const used = highlightSlice(start, end, charLimit, remainingSegments)
        remainingChars = Math.max(0, remainingChars - (end - start))
        remainingSegments = Math.max(0, remainingSegments - used)
      }

      const flushRun = (): void => {
        if (runStart !== -1) {
          consumeSlice(runStart, runEnd, Math.min(runEnd - runStart, remainingChars))
          runStart = runEnd = -1
        }
      }

      for (let line = startLine; line < endLine; line += 1) {
        const lStart = lineStarts[line]!
        const lEnd = line + 1 < lineCount ? lineStarts[line + 1]! - 1 : text.length
        const lLen = lEnd - lStart
        if (lLen > MAX_SINGLE_LINE_HIGHLIGHT_CHARS) {
          flushRun()
          const prefixLen = Math.min(MAX_SINGLE_LINE_HIGHLIGHT_CHARS, remainingChars)
          if (prefixLen > 0 && remainingSegments > 1) {
            consumeSlice(lStart, lStart + prefixLen, prefixLen)
          }
          pushSpan(lEnd - cursor, 0)
          continue
        }
        if ((runStart === -1 ? lLen : lEnd - runStart) > remainingChars) {
          flushRun()
          if (lLen > remainingChars) {
            pushSpan(lEnd - cursor, 0)
            continue
          }
        }
        runStart = runStart === -1 ? lStart : runStart
        runEnd = lEnd
      }
      flushRun()
      pushSpan(blockEnd - cursor, 0)
    }
  } catch {
    return null
  }

  if (!hasNonPlain || cursor !== blockEnd || segKinds.length === 0) {
    return null
  }
  const lastStart = segStarts[segStarts.length - 1]
  if (
    budget?.trimCappedTail &&
    fastUsedSegs >= maxBlockSegments - 128 &&
    segKinds[segKinds.length - 1] === 0 &&
    lastStart !== undefined &&
    cursor - lastStart > 256 &&
    text.includes('\n', lastStart)
  ) {
    segKinds.pop()
    segStarts.pop()
    cursor = lastStart
    if (segKinds.length === 0) {
      return null
    }
  }
  segStarts.push(cursor)
  return {
    startOffset: blockStart,
    endOffset: cursor,
    starts: Int32Array.from(segStarts),
    kinds: Uint8Array.from(segKinds)
  }
}

export function visibleHighlightBlockRange(
  document: { readonly lineCount: number; readonly blockCount: number },
  scrollOffset: number,
  viewportHeight: number,
  topInset: number,
  lineHeight: number
): HighlightBlockRange | null {
  const { lineCount, blockCount } = document
  if (lineCount <= 0 || blockCount <= 0 || lineHeight <= 0) {
    return null
  }
  const height = viewportHeight > 0 ? viewportHeight : lineHeight * 40
  const firstLine = Math.max(
    0,
    Math.min(lineCount - 1, Math.floor((scrollOffset - topInset) / lineHeight))
  )
  const lastLine = Math.max(
    firstLine,
    Math.min(lineCount - 1, Math.ceil((scrollOffset + height - topInset) / lineHeight))
  )
  const startBlock = Math.min(blockCount - 1, Math.floor(firstLine / PREVIEW_HIGHLIGHT_BLOCK_LINES))
  const endBlock = Math.min(
    blockCount - 1,
    startBlock + MAX_VISIBLE_HIGHLIGHT_BLOCKS - 1,
    Math.floor(lastLine / PREVIEW_HIGHLIGHT_BLOCK_LINES)
  )
  return { startBlock, endBlock }
}

function nextBlockToHighlight(
  document: SchedulableDocument,
  range: HighlightBlockRange | null,
  overscanBlocks: number
): number | null {
  if (!document.highlightable || document.blockCount <= 0 || !range) {
    return null
  }
  const need = (b: number) => b >= 0 && b < document.blockCount && !document.isBlockHighlighted(b)
  const start = Math.max(0, Math.min(document.blockCount - 1, range.startBlock))
  const end = Math.max(start, Math.min(document.blockCount - 1, range.endBlock))
  for (let b = start; b <= end; b += 1) {
    if (need(b)) {
      return b
    }
  }
  for (let d = 1; d <= overscanBlocks; d += 1) {
    if (need(end + d)) {
      return end + d
    }
    if (need(start - d)) {
      return start - d
    }
  }
  return null
}

// Schedule highlighting after paint (rAF -> macrotask) so frame 1 paints plain text before lexing.
function defaultScheduleAfterPaint(cb: () => void): () => void {
  let timerId: ReturnType<typeof setTimeout> | null = null
  let rafId =
    typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(() => {
          rafId = null
          timerId = setTimeout(cb, 0)
        })
      : null
  if (rafId === null) {
    timerId = setTimeout(cb, 0)
  }
  return () => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
    }
    if (timerId !== null) {
      clearTimeout(timerId)
    }
  }
}

export function createPreviewHighlightScheduler(
  document: SchedulableDocument,
  onBlockHighlighted: () => void,
  options?: { overscanBlocks?: number; scheduleFrame?: (cb: () => void) => () => void }
): PreviewHighlightScheduler {
  const overscanBlocks = options?.overscanBlocks ?? 1
  const scheduleFrame = options?.scheduleFrame ?? defaultScheduleAfterPaint
  let disposed = false
  let currentRange: HighlightBlockRange | null = null
  let cancelScheduled: (() => void) | null = null
  const pickNext = () => nextBlockToHighlight(document, currentRange, overscanBlocks)

  const scheduleIfNeeded = (): void => {
    if (!disposed && cancelScheduled === null && pickNext() !== null) {
      cancelScheduled = scheduleFrame(step)
    }
  }

  const step = (): void => {
    cancelScheduled = null
    for (let attempts = 0; attempts < 8 && !disposed; attempts += 1) {
      const block = pickNext()
      if (block === null) {
        return
      }
      if (document.highlightBlock(block)) {
        onBlockHighlighted()
        break
      }
    }
    scheduleIfNeeded()
  }

  return {
    setVisibleRange(range) {
      const same =
        currentRange?.startBlock === range?.startBlock && currentRange?.endBlock === range?.endBlock
      if (!disposed && !same) {
        currentRange = range
        scheduleIfNeeded()
      }
    },
    dispose() {
      disposed = true
      cancelScheduled?.()
      cancelScheduled = null
    }
  }
}

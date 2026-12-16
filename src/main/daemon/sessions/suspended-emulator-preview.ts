import type { TerminalCursorContext } from '../../../shared/terminal/input/terminal-composer-draft'
import type { TerminalGridReadOptions } from '../../../shared/terminal/viewport/terminal-line-applied-columns'
import { MAX_IDLE_SUSPEND_CELLS } from '../emulation/headless-emulator-modes'
import type { HeadlessEmulator } from '../emulation/headless-emulator'
import type { HeadlessTerminalRow } from '../emulation/headless-terminal-rows'
import {
  type SnapshotParts,
  captureSuspendedSnapshot,
  type CompressedSuspendedSnapshotBlock
} from './suspended-snapshot-blocks'
import { lz4CompressBlock, lz4DecompressBlock } from './checkpoint-lz4-block'

// Cache up to 200 history rows beyond the viewport for main-owned tail reads.
export const SUSPENDED_TAIL_HISTORY_ROW_CACHE_LIMIT = 200
// Pre-capture all publication byte-budget candidate depths as independent LZ4 blocks so mobile/tail reads never wake @xterm/headless or inflate full history.
export const SUSPENDED_TRIMMED_SNAPSHOT_DEPTHS = [0, 25, 100, 250, 500, 1000] as const

/** Rounds a tail depth up to the next cached checkpoint depth (up to 1000) so callers can trim locally without waking suspended slots. */
export function nextCoveringSuspendedScrollbackDepth(requestedRows: number): number {
  const normalized = Math.max(0, Math.floor(requestedRows))
  for (const depth of SUSPENDED_TRIMMED_SNAPSHOT_DEPTHS) {
    if (depth >= normalized) {
      return depth
    }
  }
  return normalized
}

export function* captureTrimmedSnapshotBlocks(
  emulator: HeadlessEmulator,
  snapshot: SnapshotParts
): Generator<
  void,
  { depths: number[]; blocks?: Record<number, CompressedSuspendedSnapshotBlock> }
> {
  const blocks: Record<number, CompressedSuspendedSnapshotBlock> = {}
  const depths: number[] = []
  for (const depth of SUSPENDED_TRIMMED_SNAPSHOT_DEPTHS) {
    if (snapshot.scrollbackLines > depth) {
      yield
      blocks[depth] = yield* captureSuspendedSnapshot(emulator, depth, snapshot)
      depths.push(depth)
    }
  }
  return depths.length > 0 ? { depths, blocks } : { depths }
}

export type SuspendedTerminalVisibleRange = {
  readonly start: number
  readonly endExclusive: number
  readonly totalLength: number
}

export type SuspendedTerminalPreview = {
  readonly visibleRows: readonly HeadlessTerminalRow[]
  readonly clippedVisibleRows?: readonly HeadlessTerminalRow[]
  readonly visibleRange: SuspendedTerminalVisibleRange
  readonly cursorLineContext: TerminalCursorContext | null
  readonly clippedCursorLineContext?: TerminalCursorContext | null
  readonly cursorOnEmptyPromptLine: boolean
  readonly compressedTailRows?: Uint8Array
  readonly uncompressedTailRowsBytes?: number
  readonly tailRowCount: number
}

function rowsEqual(a: readonly HeadlessTerminalRow[], b: readonly HeadlessTerminalRow[]): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].text !== b[i].text ||
      a[i].metadata.wrapped !== b[i].metadata.wrapped ||
      a[i].metadata.trailingSpaces !== b[i].metadata.trailingSpaces
    ) {
      return false
    }
  }
  return true
}

function cloneRows(rows: readonly HeadlessTerminalRow[]): HeadlessTerminalRow[] {
  return rows.map((row) => ({ text: row.text, metadata: { ...row.metadata } }))
}

function sliceCursorLineContext(
  context: TerminalCursorContext | null,
  rowsAbove: number | undefined,
  viewportRows: number
): TerminalCursorContext | null {
  if (!context) {
    return null
  }
  const radius = Math.max(0, Math.floor(rowsAbove ?? viewportRows))
  const keepAbove = radius + 1
  return {
    ...context,
    rows: context.rows.slice(-keepAbove),
    typedRows: context.typedRows.slice(-keepAbove),
    ...(context.promptGlyphBoldRows
      ? { promptGlyphBoldRows: context.promptGlyphBoldRows.slice(-keepAbove) }
      : {}),
    ...(context.rowsWrapped ? { rowsWrapped: context.rowsWrapped.slice(-keepAbove) } : {}),
    rowsBelow: context.rowsBelow.slice(0, radius),
    typedRowsBelow: context.typedRowsBelow.slice(0, radius),
    ...(context.rowsBelowWrapped
      ? { rowsBelowWrapped: context.rowsBelowWrapped.slice(0, radius) }
      : {}),
    ...(context.rowsBelowCustomForeground
      ? { rowsBelowCustomForeground: context.rowsBelowCustomForeground.slice(0, radius) }
      : {})
  }
}

export function* captureSuspendedTerminalPreview(
  emulator: HeadlessEmulator
): Generator<void, SuspendedTerminalPreview> {
  const visibleRows = yield* emulator.getRowSteps()
  yield
  const clippedRows = yield* emulator.getRowSteps(undefined, { clipToGrid: true })
  const hasClippedDiff = !rowsEqual(visibleRows, clippedRows)
  const visibleRange = emulator.getVisibleBufferRange()
  yield
  const cursorLineContext = emulator.getCursorLineContext()
  yield
  const clippedCursorLineContext = hasClippedDiff
    ? emulator.getCursorLineContext(undefined, { clipToGrid: true })
    : undefined
  const cursorOnEmptyPromptLine = emulator.isCursorOnEmptyPromptLine()
  if (visibleRange.totalLength <= visibleRows.length) {
    return {
      visibleRows,
      ...(hasClippedDiff ? { clippedVisibleRows: clippedRows } : {}),
      visibleRange,
      cursorLineContext,
      ...(hasClippedDiff ? { clippedCursorLineContext } : {}),
      cursorOnEmptyPromptLine,
      tailRowCount: visibleRows.length
    }
  }
  yield
  // Bound the single JSON and LZ4 block even on very wide, short terminals.
  const maxTailRows = Math.floor(MAX_IDLE_SUSPEND_CELLS / emulator.getAppliedSize().cols)
  const tailRows = yield* emulator.getRowSteps(
    Math.min(maxTailRows, SUSPENDED_TAIL_HISTORY_ROW_CACHE_LIMIT + visibleRows.length)
  )
  yield
  const rawTail = Buffer.from(JSON.stringify(tailRows), 'utf8')
  const compressedTailRows = lz4CompressBlock(rawTail)
  return {
    visibleRows,
    ...(hasClippedDiff ? { clippedVisibleRows: clippedRows } : {}),
    visibleRange,
    cursorLineContext,
    ...(hasClippedDiff ? { clippedCursorLineContext } : {}),
    cursorOnEmptyPromptLine,
    compressedTailRows,
    uncompressedTailRowsBytes: rawTail.byteLength,
    tailRowCount: tailRows.length
  }
}

export function readSuspendedPreviewVisibleRows(
  preview: SuspendedTerminalPreview,
  options?: TerminalGridReadOptions
): HeadlessTerminalRow[] {
  const rows = options?.clipToGrid
    ? (preview.clippedVisibleRows ?? preview.visibleRows)
    : preview.visibleRows
  return cloneRows(rows)
}

export function readSuspendedPreviewCursorContext(
  preview: SuspendedTerminalPreview,
  viewportRows: number,
  rowsAbove?: number,
  options?: TerminalGridReadOptions
): TerminalCursorContext | null {
  const base =
    options?.clipToGrid && preview.clippedCursorLineContext !== undefined
      ? preview.clippedCursorLineContext
      : preview.cursorLineContext
  return sliceCursorLineContext(base, rowsAbove, viewportRows)
}

export function readSuspendedPreviewTailRows(
  preview: SuspendedTerminalPreview,
  limit: number
): HeadlessTerminalRow[] | null {
  const bounded = Math.max(0, Math.floor(limit))
  if (bounded === 0) {
    return []
  }
  // Only answer when the cached tail covers the requested depth (or the entire buffer).
  if (bounded > preview.tailRowCount && preview.tailRowCount < preview.visibleRange.totalLength) {
    return null
  }
  if (!preview.compressedTailRows || preview.uncompressedTailRowsBytes === undefined) {
    return cloneRows(preview.visibleRows.slice(-bounded))
  }
  try {
    const raw = lz4DecompressBlock(preview.compressedTailRows, preview.uncompressedTailRowsBytes)
    const parsed: HeadlessTerminalRow[] = JSON.parse(
      Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8')
    )
    return parsed.slice(-bounded)
  } catch {
    return null
  }
}

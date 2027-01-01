import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react'
import { recomputeOn } from '../../hooks/recompute-on'
import type { MobileDiffLine } from '../../source-control/review/diff-state/mobile-diff-lines'
import {
  createPreviewHighlightScheduler,
  type PreviewHighlightScheduler
} from '../preview/mobile-file-preview-highlight-blocks'
import { highlightMobileDiffLines, type MobileHighlightedDiffLine } from './mobile-file-syntax'

const BLOCK_ROWS = 64
const OVERSCAN_BLOCKS = 2

type DiffLine = MobileHighlightedDiffLine<MobileDiffLine>
type LineRow = { kind: 'line'; line: DiffLine; lineIndex: number }

// By the loaded lines, so a file seen again keeps its colours and a new load starts without them.
const colouredLines = new WeakMap<readonly DiffLine[], Map<number, DiffLine>>()

/** Colours the rows on screen past the part of a long diff its load coloured, as the file preview does. */
export function useDiffLineColours(
  language: string,
  lines: readonly DiffLine[],
  rows: readonly (LineRow | { kind: 'fold' | 'thread' })[]
) {
  // Counts up as rows gain colour.
  const [revision, repaint] = useReducer((count: number) => count + 1, 0)
  const visible = useRef<{ startBlock: number; endBlock: number } | null>(null)
  const schedulerRef = useRef<PreviewHighlightScheduler | null>(null)

  useEffect(() => {
    const coloured = colouredLines.get(lines) ?? new Map<number, DiffLine>()
    colouredLines.set(lines, coloured)
    const lineRows = (block: number) =>
      rows
        .slice(block * BLOCK_ROWS, (block + 1) * BLOCK_ROWS)
        .flatMap((row) => (row.kind === 'line' ? [row] : []))
    const isPlain = ({ line, lineIndex }: LineRow) =>
      !line.highlighted && !coloured.has(lineIndex) && line.text.trim() !== ''
    const scheduler = createPreviewHighlightScheduler(
      {
        blockCount: Math.ceil(rows.length / BLOCK_ROWS),
        highlightable: language !== 'plaintext',
        isBlockHighlighted: (block) => !lineRows(block).some(isPlain),
        highlightBlock: (block) => {
          const drawn = lineRows(block)
          // Lines a fold parts are not one piece of code.
          const code = drawn.flatMap(({ line, lineIndex }, index) =>
            index > 0 && lineIndex !== drawn[index - 1]!.lineIndex + 1
              ? [{ kind: 'gap' as const, text: '' }, line]
              : [line]
          )
          const highlighted = highlightMobileDiffLines<(typeof code)[number]>(code, language)
          let at = 0
          for (const line of highlighted) {
            if (line.kind === 'gap') {
              continue
            }
            const row = drawn[at]!
            at += 1
            if (isPlain(row)) {
              coloured.set(row.lineIndex, { ...row.line, ...line, kind: row.line.kind })
            }
          }
          return true
        }
      },
      repaint,
      { overscanBlocks: OVERSCAN_BLOCKS }
    )
    schedulerRef.current = scheduler
    scheduler.setVisibleRange(visible.current)
    return () => scheduler.dispose()
  }, [language, lines, rows])

  // A list keeps its first handler, so this one never changes.
  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: { index?: number | null }[] }) => {
      const first = viewableItems[0]?.index ?? null
      const last = viewableItems.at(-1)?.index ?? null
      if (first !== null && last !== null) {
        visible.current = {
          startBlock: Math.floor(first / BLOCK_ROWS),
          endBlock: Math.floor(last / BLOCK_ROWS)
        }
        schedulerRef.current?.setVisibleRange(visible.current)
      }
    },
    []
  )
  // The colours are kept outside React, so each repaint hands the list a new reader of them.
  const colourOf = useMemo(
    () =>
      recomputeOn(
        [revision],
        () => (lineIndex: number) => colouredLines.get(lines)?.get(lineIndex)
      ),
    [lines, revision]
  )
  return { colourOf, onViewableItemsChanged }
}

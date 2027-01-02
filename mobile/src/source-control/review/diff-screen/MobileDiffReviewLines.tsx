import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  FlatList,
  Platform,
  Pressable,
  Text,
  View,
  type HostInstance,
  type ViewStyle
} from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { UnfoldVertical } from 'lucide-react-native'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { DIFF_LINE_ID_PREFIX } from '../diff-state/mobile-diff-format'
import {
  MobileDiffReviewCharWidthProbe,
  MobileDiffReviewLine,
  mobileCodeRowWidth,
  mobileDiffReviewGutterWidth,
  mobileDiffReviewNumberWidth
} from './MobileDiffReviewLine'
import {
  EXPAND_LINE_BUTTON_WIDTH,
  computeExpandedCodeColumns,
  createFixedLineItemLayout,
  measureMobileDiffLineMetrics,
  nextExpandedLineLimits
} from '../../../files/session-documents/mobile-code-line-display'
import { useCodeLineMetrics } from '../../../files/session-documents/use-code-line-metrics'
import { useDiffLineColours } from '../../../files/session-documents/use-diff-line-colours'
import { resolveMobileSyntaxLanguage } from '../../../files/session-documents/mobile-file-syntax'
import type { ReviewDiffLine } from '../diff-state/mobile-diff-review-screen-model'
import {
  buildMobileDiffReviewRows,
  type MobileDiffReviewRow
} from '../diff-state/mobile-diff-review-rows'
import {
  carryOpenedLines,
  mobileDiffLineMoves,
  type LineRange,
  type OpenedLines
} from '../diff-state/mobile-diff-line-changes'
import { mobileDiffReviewStylesSheet } from './mobile-diff-review-screen-styles'
import type { MobileDiffReviewThread } from '../diff-actions/mobile-diff-review-github'
import { MobileDiffReviewThreadRow } from './MobileDiffReviewThreadRow'
import { DiffReadingPlace } from './DiffReadingPlace'
import type { PrThreadActions } from '../pull-request/comments/PrThreadRow'
import { useNow } from '../../../hooks/use-now'
import { triggerSelection } from '../../../platform/haptics/haptics'
import { useThemedStyles } from '../../../theme/themed-styles'
import { spacing } from '../../../theme/mobile-theme'
import { useNavRailHasRoom } from '../../../layout/nav-rail'

const RANGE_PICK_LONG_PRESS_MS = 350
const MAX_SCROLL_ATTEMPTS = 10
const NO_LINE_NOTES: readonly DiffComment[] = []
const SCROLL_RETRY_MS = 100
const NOTES_WIDTH = 40
const keyExtractor = (row: MobileDiffReviewRow<ReviewDiffLine>) => row.key

// Keyed by file, so folds the reader opened close again on the next file.
export function MobileDiffReviewLines({
  lines,
  filePath,
  truncated,
  commentsByLine,
  staleCommentIds,
  threadsByLine,
  threadActions,
  selectedRange,
  scrollToLine,
  onScrolledToLine,
  onSelectLines,
  onOpenThread,
  onEditNote
}: {
  lines: ReviewDiffLine[]
  /** Names the language of the lines past the ones the load coloured. */
  filePath: string
  truncated: boolean
  commentsByLine: ReadonlyMap<number, DiffComment[]>
  staleCommentIds: ReadonlySet<string>
  threadsByLine: ReadonlyMap<number, readonly MobileDiffReviewThread[]>
  threadActions: PrThreadActions | undefined
  /** The picked lines, or those the open comment sheet is about. */
  selectedRange: LineRange | null
  scrollToLine: number | null
  onScrolledToLine: () => void
  /** Absent where lines take no notes, e.g. a past commit's files. Null clears the pick. */
  onSelectLines?: (range: LineRange | null) => void
  onOpenThread: (threadId: string, focusReply: boolean) => void
  onEditNote: (comment: DiffComment) => void
}) {
  const styles = useThemedStyles(mobileDiffReviewStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const now = useNow(60_000, threadsByLine.size > 0)
  const insets = useSafeAreaInsets()
  // The review's footer stands in the side strip there, so the last line needs no room for it.
  const inRail = useNavRailHasRoom()
  // What the reader opened stays open when an agent's edit brings new lines.
  const [opened, setOpened] = useState<OpenedLines>(() => ({
    lines,
    unfolded: new Set(),
    limits: new Map()
  }))
  const { unfolded, limits: expandedLimits } = useMemo(
    () => carryOpenedLines(opened, lines),
    [lines, opened]
  )
  const rows = useMemo(
    () => buildMobileDiffReviewRows(lines, unfolded, new Set(commentsByLine.keys()), threadsByLine),
    [commentsByLine, lines, unfolded, threadsByLine]
  )
  const openFold = (startIndex: number, endIndex: number) =>
    setOpened((current) => {
      const carried = carryOpenedLines(current, lines)
      const next = new Set(carried.unfolded)
      for (let index = startIndex; index < endIndex; index += 1) {
        next.add(index)
      }
      return { ...carried, unfolded: next }
    })

  // Long lines run on one line and the whole file scrolls sideways, so every row is as wide as the longest (capped for layout safety).
  const { charWidth, lineHeight, viewportWidth, measure } = useCodeLineMetrics()
  const language = useMemo(() => resolveMobileSyntaxLanguage(filePath), [filePath])
  const { colourOf, onViewableItemsChanged } = useDiffLineColours(language, lines, rows)
  // Parent-owned per-line display limits keep row truncation and frame width in sync across virtualization.
  const expandLine = useCallback(
    (lineIndex: number) =>
      setOpened((current) => {
        const carried = carryOpenedLines(current, lines)
        return { ...carried, limits: nextExpandedLineLimits(carried.limits, lineIndex) }
      }),
    [lines]
  )
  // Keep line scan independent of charWidth so measuring the font probe doesn't rescan all diff lines.
  const { digits, codeColumns, hasLongLines } = useMemo(
    () => measureMobileDiffLineMetrics(lines),
    [lines]
  )
  const effectiveColumns = useMemo(
    () => computeExpandedCodeColumns(codeColumns, expandedLimits, (index) => lines[index]?.text),
    [codeColumns, expandedLimits, lines]
  )
  const numberWidth = mobileDiffReviewNumberWidth(digits, charWidth)
  const gutterWidth = mobileDiffReviewGutterWidth(numberWidth)
  const hasNotes = commentsByLine.size > 0
  const rowWidth =
    Platform.OS === 'web'
      ? Math.max(
          viewportWidth,
          mobileCodeRowWidth(gutterWidth, effectiveColumns, charWidth) +
            (hasNotes ? NOTES_WIDTH : 0) +
            (hasLongLines ? EXPAND_LINE_BUTTON_WIDTH : 0)
        )
      : 0
  const rowFrame = useMemo<ViewStyle>(
    () => (rowWidth > 0 ? { width: rowWidth, minWidth: '100%' } : {}),
    [rowWidth]
  )
  // Folds, threads and the footer hold still in the viewport while the code slides under them.
  const viewportRow = useMemo<ViewStyle>(
    () =>
      Platform.OS === 'web' && viewportWidth > 0
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RN Web renders CSS sticky; this branch never reaches native.
          { position: 'sticky' as ViewStyle['position'], left: 0, width: viewportWidth }
        : {},
    [viewportWidth]
  )
  // Enable fixed-height layout only after measuring the probe's scaled line height so Android font scaling stays exact.
  const getLineItemLayout = useMemo(
    () =>
      Platform.OS === 'web' && !hasNotes && lineHeight > 0 && rows.every((r) => r.kind === 'line')
        ? createFixedLineItemLayout(lineHeight)
        : undefined,
    [hasNotes, lineHeight, rows]
  )

  const listRef = useRef<FlatList<MobileDiffReviewRow<ReviewDiffLine>>>(null)
  const scrollFailedRef = useRef(false)
  const [scrollAttempt, setScrollAttempt] = useState(0)
  useEffect(() => {
    if (scrollToLine === null) {
      return
    }
    const index = rows.findIndex(
      (row) =>
        row.kind === 'line' && row.line.kind !== 'delete' && row.line.newLineNumber === scrollToLine
    )
    if (index !== -1) {
      // An unmeasured row can't be scrolled to yet: jump near it, let it lay out, and try again.
      scrollFailedRef.current = false
      listRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0.3 })
      if (!scrollFailedRef.current || scrollAttempt >= MAX_SCROLL_ATTEMPTS) {
        onScrolledToLine()
        return
      }
      const retry = setTimeout(() => setScrollAttempt((attempt) => attempt + 1), SCROLL_RETRY_MS)
      return () => clearTimeout(retry)
    }
    // A target inside folded context opens its fold first; the next rows then have it.
    const lineIndex = lines.findIndex(
      (line) => line.kind !== 'delete' && line.newLineNumber === scrollToLine
    )
    const fold = rows.find(
      (row) => row.kind === 'fold' && lineIndex >= row.startIndex && lineIndex < row.endIndex
    )
    if (fold?.kind === 'fold') {
      openFold(fold.startIndex, fold.endIndex)
    } else {
      onScrolledToLine()
    }
  }, [lines, onScrolledToLine, rows, scrollAttempt, scrollToLine])

  // Long-press then drag picks lines. The screen only renders as the page (the native route mounts the web shell),
  // so the row under the finger comes from the document: no cached layout can go stale as folds and threads move rows.
  const [dragRange, setDragRange] = useState<{ anchor: number; line: number } | null>(null)
  // The gesture's own copy, read when it ends; the state only paints the highlight.
  const dragRangeRef = useRef<{ anchor: number; line: number } | null>(null)
  // The release that ends a pick also reaches the starting row as a tap; that tap must not replace the range.
  const pickConsumedTapRef = useRef(false)
  // Browsers decide on the first touchmove whether to scroll; once a pick is live, claim it so the drag isn't cancelled.
  const frameRef = useRef<HostInstance>(null)
  useEffect(() => {
    const node: unknown = frameRef.current
    if (Platform.OS !== 'web' || !(node instanceof EventTarget)) {
      return
    }
    const holdTouch = (event: Event) => {
      if (dragRangeRef.current) {
        event.preventDefault()
      }
    }
    node.addEventListener('touchmove', holdTouch, { passive: false })
    return () => node.removeEventListener('touchmove', holdTouch)
  }, [])
  const onSelectLinesRef = useRef(onSelectLines)
  useEffect(() => {
    onSelectLinesRef.current = onSelectLines
  }, [onSelectLines])
  const pickEnabled = onSelectLines !== undefined
  const pick = useMemo(() => {
    const updateDragRange = (next: { anchor: number; line: number } | null) => {
      dragRangeRef.current = next
      setDragRange(next)
    }
    const lineAt = (x: number, y: number): number | null => {
      if (typeof document === 'undefined') {
        return null
      }
      const row = document.elementFromPoint(x, y)?.closest(`[id^="${DIFF_LINE_ID_PREFIX}"]`)
      const line = row ? Number(row.id.slice(DIFF_LINE_ID_PREFIX.length)) : Number.NaN
      return Number.isInteger(line) ? line : null
    }
    return (
      Gesture.Pan()
        .enabled(pickEnabled)
        .activateAfterLongPress(RANGE_PICK_LONG_PRESS_MS)
        .shouldCancelWhenOutside(false)
        .runOnJS(true)
        // A new touch starts fresh, so a pick whose release sent no tap can't swallow the next real one.
        .onBegin(() => {
          pickConsumedTapRef.current = false
        })
        .onStart((event) => {
          const line = lineAt(event.absoluteX, event.absoluteY)
          if (line !== null) {
            triggerSelection()
            updateDragRange({ anchor: line, line })
          }
        })
        .onUpdate((event) => {
          const line = lineAt(event.absoluteX, event.absoluteY)
          const prev = dragRangeRef.current
          if (line !== null && prev && prev.line !== line) {
            updateDragRange({ ...prev, line })
          }
        })
        .onFinalize((_event, success) => {
          const picked = dragRangeRef.current
          updateDragRange(null)
          if (picked && success) {
            pickConsumedTapRef.current = true
          }
          // A cancelled drag (the browser took the touch, say) picks nothing.
          if (picked && success) {
            onSelectLinesRef.current?.({
              startLine: Math.min(picked.anchor, picked.line),
              line: Math.max(picked.anchor, picked.line)
            })
          }
        })
    )
  }, [pickEnabled])
  // A tap picks one line, and a tap inside the pick clears it. Through a ref, so a drag step
  // re-renders only the rows whose highlight changed.
  const selectedRef = useRef(selectedRange)
  useEffect(() => {
    selectedRef.current = selectedRange
  }, [selectedRange])
  const pickOneLine = useCallback(
    (line: number) => {
      if (pickConsumedTapRef.current) {
        pickConsumedTapRef.current = false
        return
      }
      const current = selectedRef.current
      if (current && line >= current.startLine && line <= current.line) {
        onSelectLines?.(null)
        return
      }
      triggerSelection()
      onSelectLines?.({ startLine: line, line })
    },
    [onSelectLines]
  )
  const highlighted: LineRange | null = dragRange
    ? {
        startLine: Math.min(dragRange.anchor, dragRange.line),
        line: Math.max(dragRange.anchor, dragRange.line)
      }
    : selectedRange

  return (
    <GestureDetector gesture={pick}>
      <View
        ref={frameRef}
        style={styles.diffListFrame}
        onLayout={({ nativeEvent: { layout } }) =>
          layout.width > 0 && measure({ viewportWidth: layout.width })
        }
      >
        <MobileDiffReviewCharWidthProbe onMeasure={measure} />
        <FlatList<MobileDiffReviewRow<ReviewDiffLine>>
          ref={listRef}
          data={rows}
          style={styles.diffList}
          // The list holds still while lines are being picked, so the drag selects instead of scrolling.
          scrollEnabled={dragRange === null}
          initialNumToRender={36}
          maxToRenderPerBatch={24}
          windowSize={7}
          updateCellsBatchingPeriod={32}
          getItemLayout={getLineItemLayout}
          onViewableItemsChanged={onViewableItemsChanged}
          onScrollToIndexFailed={(info) => {
            scrollFailedRef.current = true
            listRef.current?.scrollToOffset({
              offset: Math.max(0, info.averageItemLength * info.index),
              animated: false
            })
          }}
          keyExtractor={keyExtractor}
          renderItem={({ item: row }) => (
            <View style={rowFrame}>
              {row.kind === 'fold' ? (
                <Pressable
                  style={({ pressed }) => [
                    styles.foldRow,
                    viewportRow,
                    pressed && styles.buttonPressed
                  ]}
                  onPress={() => openFold(row.startIndex, row.endIndex)}
                  accessibilityRole="button"
                  accessibilityLabel={t(
                    'components.diffReviewBody.showUnchangedLines',
                    'Show {{count}} unchanged lines',
                    { count: row.hiddenCount }
                  )}
                >
                  <View style={[styles.foldIcon, { width: gutterWidth }]}>
                    <UnfoldVertical size={14} color={colors.diffFoldText} strokeWidth={2} />
                  </View>
                  <View style={styles.foldBody}>
                    <Text style={styles.foldText}>
                      {row.hiddenCount === 1
                        ? t(
                            'components.diffReviewBody.unchangedLines_one',
                            '{{count}} unchanged line',
                            {
                              count: row.hiddenCount
                            }
                          )
                        : t(
                            'components.diffReviewBody.unchangedLines_other',
                            '{{count}} unchanged lines',
                            { count: row.hiddenCount }
                          )}
                    </Text>
                    {row.enclosingLine ? (
                      <Text style={styles.foldContext} numberOfLines={1}>
                        {row.enclosingLine}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
              ) : row.kind === 'thread' ? (
                <View style={viewportRow}>
                  <MobileDiffReviewThreadRow
                    thread={row.thread}
                    actions={threadActions}
                    now={now}
                    onOpenThread={(focusReply) => onOpenThread(row.thread.threadId, focusReply)}
                  />
                </View>
              ) : (
                <MobileDiffReviewLine
                  line={colourOf(row.lineIndex) ?? row.line}
                  comments={commentsByLine.get(row.line.newLineNumber ?? -1) ?? NO_LINE_NOTES}
                  staleCommentIds={staleCommentIds}
                  numberWidth={numberWidth}
                  selected={
                    highlighted !== null &&
                    row.line.kind !== 'delete' &&
                    row.line.newLineNumber !== undefined &&
                    row.line.newLineNumber >= highlighted.startLine &&
                    row.line.newLineNumber <= highlighted.line
                  }
                  {...(onSelectLines ? { onSelectLine: pickOneLine } : {})}
                  onEditNote={onEditNote}
                  lineIndex={row.lineIndex}
                  displayLimit={expandedLimits.get(row.lineIndex)}
                  onExpandLine={expandLine}
                />
              )}
            </View>
          )}
          contentContainerStyle={[
            styles.diffListContent,
            inRail && { paddingBottom: insets.bottom + spacing.lg }
          ]}
          ListFooterComponentStyle={rowFrame}
          ListFooterComponent={
            truncated ? (
              <Text style={[styles.truncatedText, viewportRow]}>
                {t('components.diffReviewBody.diffTruncated', 'Diff truncated for mobile preview.')}
              </Text>
            ) : undefined
          }
        />
        <DiffReadingPlace
          list={listRef}
          lines={lines}
          rows={rows}
          lineHeight={lineHeight}
          movesOf={mobileDiffLineMoves}
        />
      </View>
    </GestureDetector>
  )
}

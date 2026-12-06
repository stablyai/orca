import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FlatList, Platform, type HostInstance, type ViewStyle } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { UnfoldVertical } from 'lucide-react-native'
import type { DiffComment } from '../../../../../src/shared/file-review/diff-comment-types'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import {
  DIFF_LINE_ID_PREFIX,
  MobileDiffReviewCharWidthProbe,
  MobileDiffReviewLine,
  mobileCodeLineColumns,
  mobileCodeRowWidth,
  mobileDiffReviewGutterWidth,
  mobileDiffReviewNumberWidth
} from './MobileDiffReviewLine'
import type { ReviewDiffLine } from '../diff-state/mobile-diff-review-screen-model'
import {
  buildMobileDiffReviewRows,
  type MobileDiffReviewRow
} from '../diff-state/mobile-diff-review-rows'
import type { MobileDiffReviewThread } from '../diff-actions/mobile-diff-review-github'
import { MobileDiffReviewThreadRow } from './MobileDiffReviewThreadRow'
import type { PrThreadActions } from '../pull-request/comments/PrThreadRow'
import { useNow } from '../../../hooks/use-now'
import { triggerSelection } from '../../../platform/haptics/haptics'
import { MotionSurface, Pressable, Text, View } from '../../../ui/primitives'
import { Icon } from '../../../ui/icon'
import { pressScaleStyle } from '../../../ui/press'

const NO_OPENED_LINES: ReadonlySet<number> = new Set()

const RANGE_PICK_LONG_PRESS_MS = 350
const MAX_SCROLL_ATTEMPTS = 10
const NO_LINE_NOTES: readonly DiffComment[] = []
const SCROLL_RETRY_MS = 100
const NOTES_WIDTH = 40
// Room under the last line, clear of the bottom toolbar.
const LIST_END_SPACE = 140
// On the page the rows run as wide as the longest line and scroll sideways together. A sideways scroller inside
// the vertical list keeps each swipe on one axis, as nested scrollers do in WebKit.
const LIST_CONTENT: ViewStyle = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RN Web reads CSS overflow-x; this branch never reaches native.
  ...(Platform.OS === 'web' ? ({ overflowX: 'auto' } as ViewStyle) : {}),
  paddingBottom: LIST_END_SPACE
}

export type LineRange = { startLine: number; line: number }

// Keyed by file, so folds the reader opened close again on the next file.
export function MobileDiffReviewLines({
  lines,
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
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const now = useNow(60_000, threadsByLine.size > 0)
  // Opened folds are line indexes into this load; a reload with new lines starts folded again.
  const [opened, setOpened] = useState<{ lines: ReviewDiffLine[]; indexes: ReadonlySet<number> }>(
    () => ({ lines, indexes: new Set() })
  )
  const openedLines = opened.lines === lines ? opened.indexes : NO_OPENED_LINES
  const rows = useMemo(
    () =>
      buildMobileDiffReviewRows(lines, openedLines, new Set(commentsByLine.keys()), threadsByLine),
    [commentsByLine, lines, openedLines, threadsByLine]
  )
  const openFold = (startIndex: number, endIndex: number) => {
    const next = new Set(openedLines)
    for (let index = startIndex; index < endIndex; index += 1) {
      next.add(index)
    }
    setOpened({ lines, indexes: next })
  }

  // Long lines run on one line and the whole file scrolls sideways, so every row is as wide as the longest.
  const [charWidth, setCharWidth] = useState(0)
  const [viewportWidth, setViewportWidth] = useState(0)
  // Keep line scan independent of charWidth so measuring the font probe doesn't rescan all diff lines.
  const { digits, codeColumns } = useMemo(() => {
    let maxDigits = 1
    let columns = 0
    for (const line of lines) {
      maxDigits = Math.max(maxDigits, String(line.newLineNumber ?? line.oldLineNumber ?? '').length)
      columns = Math.max(columns, mobileCodeLineColumns(line.text))
    }
    return { digits: maxDigits, codeColumns: columns }
  }, [lines])
  const numberWidth = mobileDiffReviewNumberWidth(digits, charWidth)
  const gutterWidth = mobileDiffReviewGutterWidth(numberWidth)
  const rowFrame: ViewStyle =
    Platform.OS === 'web' && charWidth > 0
      ? {
          width: Math.max(
            viewportWidth,
            mobileCodeRowWidth(gutterWidth, codeColumns, charWidth) +
              (commentsByLine.size > 0 ? NOTES_WIDTH : 0)
          )
        }
      : {}
  // Folds, threads and the footer hold still in the viewport while the code slides under them.
  const viewportRow: ViewStyle =
    Platform.OS === 'web' && viewportWidth > 0
      ? {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RN Web renders CSS sticky; this branch never reaches native.
          position: 'sticky' as ViewStyle['position'],
          left: 0,
          width: viewportWidth
        }
      : {}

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
  const pick = Gesture.Pan()
    .enabled(onSelectLines !== undefined)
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
      if (picked) {
        pickConsumedTapRef.current = true
      }
      // A cancelled drag (the browser took the touch, say) picks nothing.
      if (picked && success) {
        onSelectLines?.({
          startLine: Math.min(picked.anchor, picked.line),
          line: Math.max(picked.anchor, picked.line)
        })
      }
    })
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
        className="flex-1 bg-background"
        onLayout={(event) => setViewportWidth(event.nativeEvent.layout.width)}
      >
        <MobileDiffReviewCharWidthProbe onCharWidth={setCharWidth} />
        <FlatList<MobileDiffReviewRow<ReviewDiffLine>>
          ref={listRef}
          data={rows}
          // The list holds still while lines are being picked, so the drag selects instead of scrolling.
          scrollEnabled={dragRange === null}
          onScrollToIndexFailed={(info) => {
            scrollFailedRef.current = true
            listRef.current?.scrollToOffset({
              offset: Math.max(0, info.averageItemLength * info.index),
              animated: false
            })
          }}
          keyExtractor={(row) => row.key}
          renderItem={({ item: row }) => (
            <View style={rowFrame}>
              {row.kind === 'fold' ? (
                <Pressable
                  style={viewportRow}
                  onPress={() => openFold(row.startIndex, row.endIndex)}
                  accessibilityRole="button"
                  accessibilityLabel={t(
                    'components.diffReviewBody.showUnchangedLines',
                    'Show {{count}} unchanged lines',
                    { count: row.hiddenCount }
                  )}
                >
                  {({ pressed }) => (
                    // GitHub's blue fold band (domain colours); its words take Paper's footnote.
                    <MotionSurface
                      className="min-h-8 flex-row items-stretch"
                      style={[
                        { backgroundColor: colors.diffFoldBg },
                        // A band, so the press is the opacity alone.
                        pressScaleStyle(pressed, true)
                      ]}
                    >
                      <View
                        className="items-center justify-center"
                        style={{ width: gutterWidth, backgroundColor: colors.diffFoldGutter }}
                      >
                        <Icon icon={UnfoldVertical} size={16} color={colors.diffFoldText} />
                      </View>
                      <View className="min-w-0 flex-1 flex-row items-center gap-2 px-2">
                        <Text
                          className="shrink-0 text-footnote"
                          style={{ color: colors.diffFoldText }}
                        >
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
                          <Text
                            className="shrink font-mono text-footnote text-muted-foreground"
                            numberOfLines={1}
                          >
                            {row.enclosingLine}
                          </Text>
                        ) : null}
                      </View>
                    </MotionSurface>
                  )}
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
                  line={row.line}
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
                />
              )}
            </View>
          )}
          contentContainerStyle={LIST_CONTENT}
          ListFooterComponentStyle={rowFrame}
          ListFooterComponent={
            truncated ? (
              <Text
                className="p-3 text-center text-footnote text-muted-foreground"
                style={viewportRow}
              >
                {t('components.diffReviewBody.diffTruncated', 'Diff truncated for mobile preview.')}
              </Text>
            ) : undefined
          }
        />
      </View>
    </GestureDetector>
  )
}

import {
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  Platform,
  Text,
  View,
  VirtualizedList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewStyle,
  type VirtualizedListInstance
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { MobileHighlightedDiffLine } from '../session-documents/mobile-file-syntax'
import type { MobileDiffLine } from '../../source-control/review/diff-state/mobile-diff-lines'
import {
  MobileDiffReviewCharWidthProbe,
  MobileDiffReviewLine,
  mobileCodeRowWidth,
  mobileDiffReviewGutterWidth,
  mobileDiffReviewNumberWidth
} from '../../source-control/review/diff-screen/MobileDiffReviewLine'
import {
  EXPAND_LINE_BUTTON_WIDTH,
  computeExpandedCodeColumns,
  nextExpandedLineLimits
} from '../session-documents/mobile-code-line-display'
import { useCodeLineMetrics } from '../session-documents/use-code-line-metrics'
import { formatPreviewByteLength } from './mobile-file-preview-response'
import {
  MOBILE_FILE_PREVIEW_LINE_HEIGHT,
  previewPlaceAt,
  previewStartOffset
} from './mobile-file-preview-line-column'
import { MobileFilePreviewPlaceContext } from './mobile-file-preview-place'
import {
  createPreviewHighlightScheduler,
  visibleHighlightBlockRange,
  type PreviewHighlightScheduler
} from './mobile-file-preview-highlight-blocks'
import {
  createMobileFilePreviewDocument,
  type MobileFilePreviewDocument
} from './mobile-file-preview-syntax'
import { filePreviewStylesSheet } from './mobile-file-preview-styles'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'

type PreviewLine = MobileHighlightedDiffLine<MobileDiffLine>

const NO_NOTES: readonly never[] = []
const NO_STALE: ReadonlySet<string> = new Set()
const noop = () => {}
const getPreviewLineCount = (document: MobileFilePreviewDocument): number => document.lineCount
const getPreviewLine = (document: MobileFilePreviewDocument, index: number): PreviewLine =>
  document.getLine(index)
const keyExtractor = (line: PreviewLine): string => String(line.newLineNumber)
// codeListContent's top padding: room above line 1, so it doesn't sit against the bar.
const LIST_TOP = spacing.sm
const FALLBACK_VIEWPORT_HEIGHT = MOBILE_FILE_PREVIEW_LINE_HEIGHT * 40

/** Source on the diff screen's renderer: a pinned line-number gutter, lines that scroll sideways, the target line tinted. */
export function MobileFilePreviewSourceText({
  relativePath,
  content,
  language,
  truncated,
  byteLength,
  initialLine,
  accessibilityLabel
}: {
  relativePath: string
  content: string
  language?: string
  truncated?: boolean
  byteLength?: number
  initialLine?: number
  accessibilityLabel?: string
}) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const insets = useSafeAreaInsets()
  const document = useMemo(
    () => createMobileFilePreviewDocument(relativePath, content, language),
    [content, language, relativePath]
  )
  const { charWidth, lineHeight: measuredLineHeight, measure } = useCodeLineMetrics()
  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const [highlightRevision, setHighlightRevision] = useState(0)
  const effectiveLineHeight =
    measuredLineHeight > 0 ? measuredLineHeight : MOBILE_FILE_PREVIEW_LINE_HEIGHT
  const [expanded, setExpanded] = useState<{
    doc: MobileFilePreviewDocument
    limits: ReadonlyMap<number, number>
  }>(() => ({ doc: document, limits: new Map() }))
  const expandedLimits = expanded.doc === document ? expanded.limits : null
  const expandLine = useCallback(
    (lineIndex: number) =>
      setExpanded((cur) => ({
        doc: document,
        limits: nextExpandedLineLimits(cur.doc === document ? cur.limits : undefined, lineIndex)
      })),
    [document]
  )
  const numberWidth = mobileDiffReviewNumberWidth(String(document.lineCount).length, charWidth)
  const displayColumns = useMemo(
    () =>
      computeExpandedCodeColumns(
        document.maxColumns,
        expandedLimits,
        (index) => document.getLine(index).text
      ),
    [document, expandedLimits]
  )
  const rowFrame = useMemo<ViewStyle>(
    () =>
      Platform.OS === 'web'
        ? {
            minWidth: '100%',
            width: Math.max(
              viewport.width,
              mobileCodeRowWidth(
                mobileDiffReviewGutterWidth(numberWidth, 'file'),
                displayColumns,
                charWidth
              ) + (document.hasLongLines ? EXPAND_LINE_BUTTON_WIDTH : 0)
            )
          }
        : {},
    [charWidth, displayColumns, document.hasLongLines, numberWidth, viewport.width]
  )
  const t = useMobileTranslation()
  const target = initialLine && initialLine <= document.lineCount ? initialLine : null
  // A line past what loaded (a truncated file, or one that shrank since the link) opens at the end, saying so.
  const pastEnd = initialLine !== undefined && initialLine > document.lineCount
  const bottomPadding = spacing.xl
  const renderLine = useCallback(
    ({ item: line, index }: { item: PreviewLine; index: number }) => (
      <View style={rowFrame}>
        <MobileDiffReviewLine
          line={line}
          comments={NO_NOTES}
          staleCommentIds={NO_STALE}
          numberWidth={numberWidth}
          selected={line.newLineNumber === target}
          onEditNote={noop}
          lineIndex={index}
          displayLimit={expandedLimits?.get(index)}
          onExpandLine={expandLine}
          variant="file"
        />
      </View>
    ),
    [expandLine, expandedLimits, numberWidth, rowFrame, target]
  )

  // Wait for both list height and measured scaled line height so initialLine lands accurately under font scaling.
  const listRef = useRef<VirtualizedListInstance>(null)
  const revealedRef = useRef<string | null>(null)
  const place = useContext(MobileFilePreviewPlaceContext)
  const start = place?.start ?? null
  const revealKey = start || initialLine ? `${relativePath}:${initialLine ?? ''}` : null
  const schedulerRef = useRef<PreviewHighlightScheduler | null>(null)
  const scrollOffsetRef = useRef(0)
  const lastPathRef = useRef(relativePath)
  const layoutRef = useRef({ height: 0, lineHeight: MOBILE_FILE_PREVIEW_LINE_HEIGHT })

  const resolveOffset = useCallback(
    (viewportHeight: number, lineHeight: number) => {
      if (!revealKey || revealedRef.current === revealKey) {
        return scrollOffsetRef.current
      }
      const height = viewportHeight > 0 ? viewportHeight : FALLBACK_VIEWPORT_HEIGHT
      return previewStartOffset(start ?? (target ? { line: target, top: null } : null), {
        topInset: LIST_TOP,
        viewportHeight: height,
        lineHeight,
        end: LIST_TOP + document.lineCount * lineHeight + bottomPadding - height
      })
    },
    [bottomPadding, document.lineCount, revealKey, start, target]
  )

  // Rows are drawn from here at once, so a file opened part way down never shows its top first.
  const [firstOffset] = useState(() => {
    const offset = resolveOffset(0, effectiveLineHeight)
    // Coloured before they are first drawn; the rest of the file follows after that paint.
    const shown = visibleHighlightBlockRange(document, offset, 0, LIST_TOP, effectiveLineHeight)
    for (let block = shown?.startBlock ?? 0; block <= (shown?.endBlock ?? -1); block += 1) {
      document.highlightBlock(block, true)
    }
    return offset
  })
  const measured = viewport.height > 0 && measuredLineHeight > 0
  useLayoutEffect(() => {
    if (firstOffset > 0) {
      listRef.current?.scrollToOffset({ offset: firstOffset, animated: false })
    }
  }, [firstOffset])

  useImperativeHandle(
    place?.readRef,
    () => () => previewPlaceAt(scrollOffsetRef.current, target, layoutRef.current)
  )

  const syncVisibleRange = useCallback(
    (offset: number, viewportHeight: number, lineHeight: number) => {
      schedulerRef.current?.setVisibleRange(
        visibleHighlightBlockRange(document, offset, viewportHeight, LIST_TOP, lineHeight)
      )
    },
    [document]
  )

  useEffect(() => {
    layoutRef.current = { height: viewport.height, lineHeight: effectiveLineHeight }
    syncVisibleRange(
      resolveOffset(viewport.height, effectiveLineHeight),
      viewport.height,
      effectiveLineHeight
    )
  }, [effectiveLineHeight, resolveOffset, syncVisibleRange, viewport.height])

  // Paint plain text on frame 1, then highlight visible blocks + overscan asynchronously.
  useEffect(() => {
    if (lastPathRef.current !== relativePath) {
      lastPathRef.current = relativePath
      scrollOffsetRef.current = 0
      revealedRef.current = null
    }
    if (!document.highlightable) {
      schedulerRef.current = null
      return undefined
    }
    const scheduler = createPreviewHighlightScheduler(document, () =>
      setHighlightRevision((revision) => revision + 1)
    )
    schedulerRef.current = scheduler
    const { height, lineHeight } = layoutRef.current
    const initialOffset = resolveOffset(height, lineHeight)
    scrollOffsetRef.current = initialOffset
    syncVisibleRange(initialOffset, height, lineHeight)
    return () => {
      scheduler.dispose()
      if (schedulerRef.current === scheduler) {
        schedulerRef.current = null
      }
    }
  }, [document, relativePath, resolveOffset, syncVisibleRange])

  useEffect(() => {
    if (!revealKey || !measured || revealedRef.current === revealKey) {
      return
    }
    const offset = resolveOffset(viewport.height, measuredLineHeight)
    revealedRef.current = revealKey
    scrollOffsetRef.current = offset
    syncVisibleRange(offset, viewport.height, measuredLineHeight)
    listRef.current?.scrollToOffset({ offset, animated: false })
  }, [measured, measuredLineHeight, resolveOffset, revealKey, syncVisibleRange, viewport.height])

  const getItemLayout = useCallback(
    (_data: unknown, index: number) => ({
      length: effectiveLineHeight,
      offset: LIST_TOP + index * effectiveLineHeight,
      index
    }),
    [effectiveLineHeight]
  )

  const listExtraData = useMemo(
    () => ({ highlightRevision, expandedLimits, numberWidth, rowFrame, target }),
    [expandedLimits, highlightRevision, numberWidth, rowFrame, target]
  )

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const offset = event.nativeEvent.contentOffset.y
      const height = event.nativeEvent.layoutMeasurement.height || layoutRef.current.height
      scrollOffsetRef.current = offset
      syncVisibleRange(offset, height, layoutRef.current.lineHeight)
    },
    [syncVisibleRange]
  )

  return (
    <View style={[styles.scroll, { paddingBottom: insets.bottom }]}>
      {truncated ? (
        <MobileFilePreviewTruncatedNote byteLength={byteLength ?? content.length} bar />
      ) : null}
      {pastEnd ? (
        <Text style={styles.truncatedBar}>
          {truncated
            ? t(
                'files.filePreviewSourceText.lineNotLoaded',
                "Line {{line}} isn't in the loaded part. Showing the end.",
                { line: initialLine }
              )
            : t(
                'files.filePreviewSourceText.linePastEnd',
                'Line {{line}} is past the end of the file. Showing the end.',
                { line: initialLine }
              )}
        </Text>
      ) : null}
      <MobileDiffReviewCharWidthProbe onMeasure={measure} />
      <VirtualizedList
        ref={listRef}
        data={document}
        extraData={listExtraData}
        getItemCount={getPreviewLineCount}
        getItem={getPreviewLine}
        initialNumToRender={32}
        maxToRenderPerBatch={32}
        windowSize={7}
        removeClippedSubviews={Platform.OS === 'android'}
        onScroll={handleScroll}
        accessibilityLabel={accessibilityLabel}
        style={styles.scroll}
        contentContainerStyle={[styles.codeListContent, { paddingBottom: bottomPadding }]}
        keyExtractor={keyExtractor}
        getItemLayout={getItemLayout}
        // Only until measured: a list that keeps its first index draws nothing when it jumps to its top.
        initialScrollIndex={
          firstOffset > LIST_TOP && !measured
            ? (firstOffset - LIST_TOP) / effectiveLineHeight
            : undefined
        }
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout
          setViewport((current) =>
            current.width === width && current.height === height ? current : { width, height }
          )
        }}
        renderItem={renderLine}
      />
    </View>
  )
}

export function MobileFilePreviewTruncatedNote({
  byteLength,
  bar = false
}: {
  byteLength: number
  /** Above the code list, on the page's edge instead of inside a padded scroll. */
  bar?: boolean
}) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  return (
    <Text style={bar ? styles.truncatedBar : styles.truncatedNote}>
      {t('files.filePreviewSourceText.truncatedNote', 'Preview truncated. File size: {{size}}.', {
        size: formatPreviewByteLength(byteLength, t, locale)
      })}
    </Text>
  )
}

import {
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import type { NativeScrollEvent, NativeSyntheticEvent, VirtualizedListInstance } from 'react-native'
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
import type { MobileFilePreviewDocument } from './mobile-file-preview-syntax'
import { spacing } from '../../theme/mobile-theme'

// codeListContent's top padding: room above line 1, so it doesn't sit against the bar.
const LIST_TOP = spacing.sm
const FALLBACK_VIEWPORT_HEIGHT = MOBILE_FILE_PREVIEW_LINE_HEIGHT * 40
export const PREVIEW_LIST_BOTTOM = spacing.xl

/** Where the source list stands: it opens at the kept place or the linked line, keeps the place across Edit and
 *  Save, and colours the lines on screen first. */
export function usePreviewScroll({
  relativePath,
  document,
  initialLine,
  target,
  viewport,
  measuredLineHeight
}: {
  relativePath: string
  document: MobileFilePreviewDocument
  initialLine: number | undefined
  /** `initialLine`, or null when the file has no such line. */
  target: number | null
  viewport: { height: number }
  /** 0 until the first line has been measured. */
  measuredLineHeight: number
}) {
  const [highlightRevision, setHighlightRevision] = useState(0)
  const effectiveLineHeight =
    measuredLineHeight > 0 ? measuredLineHeight : MOBILE_FILE_PREVIEW_LINE_HEIGHT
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
        end: LIST_TOP + document.lineCount * lineHeight + PREVIEW_LIST_BOTTOM - height
      })
    },
    [document.lineCount, revealKey, start, target]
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

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const offset = event.nativeEvent.contentOffset.y
      const height = event.nativeEvent.layoutMeasurement.height || layoutRef.current.height
      scrollOffsetRef.current = offset
      syncVisibleRange(offset, height, layoutRef.current.lineHeight)
    },
    [syncVisibleRange]
  )

  return {
    listRef,
    highlightRevision,
    getItemLayout,
    // Only until measured: a list that keeps its first index draws nothing when it jumps to its top.
    initialScrollIndex:
      firstOffset > LIST_TOP && !measured
        ? (firstOffset - LIST_TOP) / effectiveLineHeight
        : undefined,
    handleScroll
  }
}

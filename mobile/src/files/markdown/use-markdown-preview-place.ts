import {
  useContext,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type RefObject
} from 'react'
import type { ScrollViewInstance } from 'react-native'
import type {
  MarkdownHeadingViews,
  PendingHeading
} from '../../components/markdown/links/use-mobile-markdown-heading-anchors'
import type { MobileFilePreviewPlace } from '../preview/mobile-file-preview-line-column'
import { MobileFilePreviewPlaceContext } from '../preview/mobile-file-preview-place'

type Mark = { line: number; y: number }

/** A line's height on the page, or the line at a height, evenly between the two marks around it. */
function across(marks: readonly Mark[], from: 'line' | 'y', value: number): number {
  const to = from === 'line' ? 'y' : 'line'
  const next = marks.findIndex(
    (mark, index) => index > 0 && (mark[from] > value || index === marks.length - 1)
  )
  const before = marks[next - 1]!
  const after = marks[next]!
  const share = (value - before[from]) / (after[from] - before[from])
  return before[to] + Math.min(1, share) * (after[to] - before[to])
}

/** Keeps the place in a drawn Markdown file, whose headings say which source line sits where. */
export function useMarkdownPreviewPlace({
  scrollView,
  content,
  shown,
  pendingAnchor
}: {
  scrollView: RefObject<ScrollViewInstance | null>
  content: string
  /** False while the source stands in for the drawn file and keeps the place itself. */
  shown: boolean
  /** The heading the file was opened at, let go of once there is a place to go back to. */
  pendingAnchor: RefObject<PendingHeading | undefined>
}): { headingViews: RefObject<MarkdownHeadingViews>; onContentSizeChange: () => void } {
  const headingViews = useRef<MarkdownHeadingViews>(new Map())
  const place = useContext(MobileFilePreviewPlaceContext)

  const measure = () => {
    const page = scrollView.current?.getInnerViewRef()?.getBoundingClientRect()
    const view = scrollView.current?.getNativeScrollRef()?.getBoundingClientRect()
    if (!page?.height || !view) {
      return null
    }
    const drawn = [...headingViews.current].flatMap(([node, heading]) => {
      const { top, height } = heading.getBoundingClientRect()
      return node.position && height > 0
        ? [{ line: node.position.start.line, y: top - page.top }]
        : []
    })
    const marks: Mark[] = [
      { line: 1, y: 0 },
      ...drawn.filter((mark) => mark.line > 1 && mark.y > 0).sort((a, b) => a.line - b.line),
      { line: content.split('\n').length + 1, y: page.height }
    ]
    return { marks, scrolled: view.top - page.top, height: view.height }
  }

  useImperativeHandle(
    shown ? place?.readRef : undefined,
    () => (): MobileFilePreviewPlace | null => {
      const drawn = measure()
      // A pixel in, as the scroll that put a line at the top was rounded.
      return drawn && { line: Math.floor(across(drawn.marks, 'y', drawn.scrolled + 1)), top: 0 }
    }
  )

  // Where the place last put the scroll; null once the reader has moved it.
  const settledAt = useRef<number | null | undefined>(undefined)
  const goToPlace = () => {
    const start = place?.start
    const drawn = start && settledAt.current !== null ? measure() : null
    if (!start || !drawn) {
      return
    }
    if (Math.abs(drawn.scrolled - (settledAt.current ?? drawn.scrolled)) > 1) {
      settledAt.current = null
      return
    }
    pendingAnchor.current = undefined
    const y = across(drawn.marks, 'line', start.line) - (start.top ?? drawn.height / 3)
    scrollView.current?.scrollTo({ y: Math.max(0, y), animated: false })
    settledAt.current = measure()?.scrolled
  }
  const startAtPlace = useEffectEvent(goToPlace)
  useLayoutEffect(() => startAtPlace(), [])

  // Diagrams and images above the line push it down as they arrive.
  return { headingViews, onContentSizeChange: goToPlace }
}

import {
  useContext,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type RefObject
} from 'react'
import type { ScrollViewInstance } from 'react-native'
import type { PendingHeading } from '../../components/markdown/links/use-mobile-markdown-heading-anchors'
import type { MarkdownBlockViews } from '../../components/markdown/MobileMarkdown'
import type { MobileFilePreviewPlace } from '../preview/mobile-file-preview-line-column'
import { MobileFilePreviewPlaceContext } from '../preview/mobile-file-preview-place'

/** A drawn block: the lines it was written on, and where it sits on the page. */
type Block = { first: number; last: number; top: number; bottom: number }

/** The line drawn at `y`, counting a block's lines evenly over its height; a gap belongs to the block under it. */
function lineAt(blocks: readonly Block[], y: number): number {
  const block = blocks.findLast(({ top }) => top <= y)
  if (block && y < block.bottom) {
    const share = (y - block.top) / (block.bottom - block.top)
    return block.first + Math.floor(share * (block.last + 1 - block.first))
  }
  return blocks.find(({ top }) => top > y)?.first ?? block?.last ?? 1
}

/** Where a line sits, or the end of the last block before it. */
function topOfLine(blocks: readonly Block[], line: number): number {
  // By line, as a footnote is drawn at the end of the page wherever it was written.
  const block = blocks
    .filter(({ first }) => first <= line)
    .reduce<Block | null>((best, next) => (best && best.first > next.first ? best : next), null)
  if (!block) {
    return 0
  }
  const share = Math.min(1, (line - block.first) / (block.last + 1 - block.first))
  return block.top + share * (block.bottom - block.top)
}

/** Keeps the place in a drawn Markdown file, whose blocks say which source line sits where. */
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
}) {
  const blockViews = useRef<MarkdownBlockViews>(new Map())
  const place = useContext(MobileFilePreviewPlaceContext)

  const readScroll = () => {
    const page = scrollView.current?.getInnerViewRef()?.getBoundingClientRect()
    const view = scrollView.current?.getNativeScrollRef()?.getBoundingClientRect()
    return page?.height && view
      ? { pageTop: page.top, scrolled: view.top - page.top, height: view.height }
      : null
  }

  const readBlocks = (pageTop: number): Block[] => {
    // The blank lines a file starts with are not drawn, nor counted.
    const above = content.slice(0, content.search(/\S/)).split('\n').length - 1
    return [...blockViews.current]
      .flatMap(([{ position }, view]): Block[] => {
        const { top, bottom } = view.getBoundingClientRect()
        return position && bottom > top
          ? [
              {
                first: above + position.start.line,
                last: above + position.end.line,
                top: top - pageTop,
                bottom: bottom - pageTop
              }
            ]
          : []
      })
      .sort((a, b) => a.top - b.top)
  }

  useImperativeHandle(
    shown ? place?.readRef : undefined,
    () => (): MobileFilePreviewPlace | null => {
      const at = readScroll()
      // A pixel in, as the scroll that put a line at the top was rounded.
      const line = at && at.scrolled > 0 ? lineAt(readBlocks(at.pageTop), at.scrolled + 1) : 1
      return at && { line, top: 0 }
    }
  )

  // Where the place last put the scroll; null once the reader has moved or touched the page.
  const settledAt = useRef<number | null | undefined>(undefined)
  const goToPlace = () => {
    const start = place?.start
    const at = start && settledAt.current !== null ? readScroll() : null
    if (!start || !at) {
      return
    }
    if (Math.abs(at.scrolled - (settledAt.current ?? at.scrolled)) > 1) {
      settledAt.current = null
      return
    }
    pendingAnchor.current = undefined
    const y = topOfLine(readBlocks(at.pageTop), start.line) - (start.top ?? at.height / 3)
    scrollView.current?.scrollTo({ y: Math.max(0, y), animated: false })
    settledAt.current = readScroll()?.scrolled
  }
  const startAtPlace = useEffectEvent(goToPlace)
  useLayoutEffect(() => startAtPlace(), [])

  return {
    blockViews,
    // Diagrams and images above the line push it down as they arrive.
    onContentSizeChange: goToPlace,
    /** From the first touch on, nothing moves the page but the reader. */
    stopFollowing: () => {
      settledAt.current = null
      pendingAnchor.current = undefined
    }
  }
}

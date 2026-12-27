import type { Heading, Root } from 'mdast'
import { useRef, type RefObject } from 'react'
import type { HostInstance, ScrollViewInstance } from 'react-native'
import type { MarkdownBlockContext } from '../blocks/mobile-markdown-blocks'
import { headingForAnchor } from './markdown-heading-anchors'

/** In-page links (`#install`) for text drawn inside `scrollView`: a tap scrolls to the heading the
 *  link names, and does nothing when no heading has that id. A heading is measured only then. */
export function useMobileMarkdownHeadingAnchors(
  root: Root,
  scrollView: RefObject<ScrollViewInstance | null> | undefined
): Pick<MarkdownBlockContext, 'headingRef' | 'onOpenAnchor'> {
  const drawn = useRef(new Map<Heading, HostInstance>())
  if (!scrollView) {
    return {}
  }
  return {
    headingRef: (node) => (instance) => {
      if (!instance) {
        return
      }
      drawn.current.set(node, instance)
      return () => {
        drawn.current.delete(node)
      }
    },
    onOpenAnchor: (anchor) => {
      const heading = headingForAnchor(root, anchor)
      const view = heading && drawn.current.get(heading)
      const scroll = scrollView.current
      const content = scroll?.getInnerViewRef()
      if (view && scroll && content) {
        view.measureLayout(content, (_x, y) => scroll.scrollTo({ y }))
      }
    }
  }
}

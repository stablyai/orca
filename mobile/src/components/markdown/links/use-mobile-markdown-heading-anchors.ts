import type { Heading, Root } from 'mdast'
import { useRef, type RefObject } from 'react'
import type { HostInstance, ScrollViewInstance } from 'react-native'
import type { MarkdownBlockContext } from '../blocks/mobile-markdown-blocks'
import { headingForAnchor } from './markdown-heading-anchors'

export type PendingHeading = { anchor: string; top?: number }
export type MarkdownHeadingViews = Map<Heading, HostInstance>

/** A heading link inside a document or arriving from another preview. */
export function useMobileMarkdownHeadingAnchors(
  root: Root,
  scrollView: RefObject<ScrollViewInstance | null> | undefined,
  initialAnchor?: RefObject<PendingHeading | undefined>,
  headingViews?: RefObject<MarkdownHeadingViews>
): Pick<MarkdownBlockContext, 'headingRef' | 'onOpenAnchor'> & { onLayout?: () => void } {
  const ownViews = useRef<MarkdownHeadingViews>(new Map())
  const drawn = headingViews ?? ownViews
  if (!scrollView) {
    return {}
  }
  const reveal = (heading: Heading | null, pending?: PendingHeading) => {
    const view = heading && drawn.current.get(heading)
    const scroll = scrollView.current
    const content = scroll?.getInnerViewRef()
    if (view && scroll && content) {
      view.measureLayout(content, (_x, y) => {
        if (scrollView.current !== scroll || (pending && initialAnchor?.current !== pending)) {
          return
        }
        if (pending) {
          pending.top = y
        }
        scroll.scrollTo({ y, animated: !pending })
      })
    }
  }
  // Images arriving above the heading can move it. Only measure until the reader scrolls.
  let target: Heading | null | undefined
  const onLayout = () => {
    const pending = initialAnchor?.current
    if (pending) {
      if (target === undefined) {
        target = headingForAnchor(root, pending.anchor)
      }
      reveal(target, pending)
    }
  }
  return {
    onLayout: initialAnchor ? onLayout : undefined,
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
      if (initialAnchor) {
        initialAnchor.current = undefined
      }
      reveal(headingForAnchor(root, anchor))
    }
  }
}

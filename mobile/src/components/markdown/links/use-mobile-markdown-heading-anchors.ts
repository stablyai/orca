import type { Heading, Root } from 'mdast'
import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { HostInstance, ScrollViewInstance } from 'react-native'
import type { MarkdownBlockContext } from '../blocks/mobile-markdown-blocks'
import { headingForAnchor } from './markdown-heading-anchors'

/** Scroll to a matching heading on entry or when an in-page link is tapped. */
export function useMobileMarkdownHeadingAnchors(
  root: Root,
  scrollView: RefObject<ScrollViewInstance | null> | undefined,
  initialAnchor?: string
): Pick<MarkdownBlockContext, 'headingRef' | 'onOpenAnchor'> {
  const drawn = useRef(new Map<Heading, HostInstance>())
  const revealed = useRef<string | undefined>(undefined)
  const measureAnchor = useCallback(
    (anchor: string, onMeasure: (scroll: ScrollViewInstance, y: number) => void) => {
      const heading = headingForAnchor(root, anchor)
      const view = heading && drawn.current.get(heading)
      const scroll = scrollView?.current
      const content = scroll?.getInnerViewRef()
      if (view && scroll && content) {
        view.measureLayout(content, (_x, y) => onMeasure(scroll, y))
      }
    },
    [root, scrollView]
  )
  useEffect(() => {
    if (revealed.current === initialAnchor) {
      return
    }
    revealed.current = undefined
    if (!initialAnchor) {
      return
    }
    let current = true
    measureAnchor(initialAnchor, (scroll, y) => {
      if (current) {
        revealed.current = initialAnchor
        scroll.scrollTo({ y, animated: false })
      }
    })
    return () => {
      current = false
    }
  }, [initialAnchor, measureAnchor])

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
    onOpenAnchor: (anchor) => measureAnchor(anchor, (scroll, y) => scroll.scrollTo({ y }))
  }
}

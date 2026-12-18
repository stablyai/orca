// A `doc`'s comments: read from its untrusted props, anchored to their quotes, and painted as CSS highlights.
import { useEffect, useMemo, type RefObject } from 'react'
import type { TspPropBag } from '../../../../../shared/tsp/tsp-document-contract'
import {
  isTspRecord,
  readArray,
  readNumber,
  readString
} from '../../../../../shared/tsp/tsp-prop-readers'
import { createDomTextSearchHighlights } from '@/lib/text-search/dom-text-search-highlights'
import {
  buildTspDocTextMap,
  resolveTspDocQuoteAt,
  tspDocRangeForSource
} from './tsp-doc-source-map'
import './tsp-doc-element.css'

export type TspDocComment = {
  readonly id: string
  readonly quote: string
  readonly note: string
  /** Source offset of the quote in the current text; -1 when it is no longer there. */
  readonly at: number
}

/** Comments in document order; unanchored ones last. */
export function readTspDocComments(props: TspPropBag, source: string): TspDocComment[] {
  const comments: TspDocComment[] = []
  for (const entry of readArray(props, 'comments')) {
    if (!isTspRecord(entry)) {
      continue
    }
    const id = readString(entry, 'id')
    const quote = readString(entry, 'quote') ?? ''
    if (!id) {
      continue
    }
    const at = resolveTspDocQuoteAt(source, quote, readNumber(entry, 'at'))
    comments.push({ id, quote, note: readString(entry, 'note') ?? '', at })
  }
  return comments.sort((a, b) => (a.at < 0 ? Infinity : a.at) - (b.at < 0 ? Infinity : b.at))
}

const highlights = createDomTextSearchHighlights({
  match: 'tsp-doc-comment',
  active: 'tsp-doc-comment-active'
})

export type TspDocAnchor = { readonly key: string; readonly at: number; readonly length: number }

/** The DOM range under `root` that draws source `[at, at + length)`. */
export function tspDocAnchorRange(
  root: Element,
  source: string,
  anchor: Pick<TspDocAnchor, 'at' | 'length'>
): Range | undefined {
  return anchor.at < 0
    ? undefined
    : tspDocRangeForSource(buildTspDocTextMap(root, source), anchor.at, anchor.at + anchor.length)
}

/** Paints `anchors` over the rendered `source` under `root`, `activeKey` stronger; repaints as the DOM settles. */
export function useTspDocHighlights(
  root: RefObject<HTMLElement | null>,
  source: string,
  anchors: readonly TspDocAnchor[],
  activeKey: string | undefined
): void {
  const instance = useMemo(() => ({}), [])
  useEffect(() => {
    const element = root.current
    if (!element) {
      return
    }
    let frame = 0
    const paint = (): void => {
      frame = 0
      const map = buildTspDocTextMap(element, source)
      let active: Range | undefined
      const ranges: Range[] = []
      for (const anchor of anchors) {
        const range =
          anchor.at < 0
            ? undefined
            : tspDocRangeForSource(map, anchor.at, anchor.at + anchor.length)
        if (range) {
          ranges.push(range)
          active = anchor.key === activeKey ? range : active
        }
      }
      highlights.setMatches(instance, ranges)
      highlights.setActive(instance, active)
    }
    paint()
    // Code highlighting and math typesetting replace text nodes after the first render.
    const observer = new MutationObserver(() => {
      if (frame === 0) {
        frame = requestAnimationFrame(paint)
      }
    })
    observer.observe(element, { childList: true, subtree: true, characterData: true })
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      highlights.clear(instance)
    }
  }, [root, source, anchors, activeKey, instance])
}

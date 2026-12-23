import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import {
  useVirtualizedScrollAnchor,
  type VirtualizedScrollAnchor
} from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import {
  scrollTopCache,
  setWithLRU
} from '@/components/editor/model-lifetime/retention/editor-view-state-cache'
import type { MarkdownPreviewBlock } from '../document-worker/markdown-preview-document-types'
import {
  findMarkdownReadingPosition,
  recordMarkdownReadingPosition,
  type MarkdownReadingPosition
} from './markdown-preview-reading-position'

const anchors = new Map<
  string,
  { anchor: VirtualizedScrollAnchor; position: MarkdownReadingPosition | null }
>()
const signatureOf = (block: MarkdownPreviewBlock) => block.contentSignature
export const markdownPreviewScrollAnchorKey = (block: MarkdownPreviewBlock): string =>
  block.sourceLine !== null && block.sourceColumn !== undefined
    ? `source:${block.sourceLine}:${block.sourceColumn}`
    : `index:${block.index}`
const elementKey = (element: HTMLDivElement): string | null =>
  element.getAttribute('data-preview-block-key')

function recordPosition(
  blocks: MarkdownPreviewBlock[],
  anchor: VirtualizedScrollAnchor
): MarkdownReadingPosition | null {
  if (!anchor) {
    return null
  }
  const index = blocks.findIndex((block) => markdownPreviewScrollAnchorKey(block) === anchor.key)
  return recordMarkdownReadingPosition(blocks, index, signatureOf)
}

export function useMarkdownPreviewScrollAnchor({
  blocks,
  rootRef,
  virtualizer,
  scrollCacheKey,
  revision,
  scrollMarks,
  viewportReady
}: {
  blocks: MarkdownPreviewBlock[]
  rootRef: RefObject<HTMLDivElement | null>
  virtualizer: Virtualizer<HTMLDivElement, HTMLDivElement>
  scrollCacheKey: string
  revision: number
  scrollMarks: ProgrammaticScrollMarks
  viewportReady: boolean
}): void {
  const [initialPosition] = useState(() => ({
    ...(anchors.get(scrollCacheKey) ?? { anchor: null, position: null }),
    offset: scrollTopCache.get(scrollCacheKey) ?? 0
  }))
  const anchorRef = useRef(initialPosition.anchor)
  const offsetRef = useRef(initialPosition.offset)
  const shouldSkipRestore = useCallback(() => !viewportReady, [viewportReady])
  const previousBlocks = useRef<MarkdownPreviewBlock[] | null>(null)
  // Map the recorded content before the virtualizer restores its old source-line key.
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    const position = previousBlocks.current
      ? recordPosition(previousBlocks.current, anchor)
      : initialPosition.position
    previousBlocks.current = blocks
    if (anchor && position) {
      const index = findMarkdownReadingPosition(blocks, position, signatureOf)
      if (index !== null) {
        anchorRef.current = { ...anchor, key: markdownPreviewScrollAnchorKey(blocks[index]) }
      }
    }
  }, [blocks, initialPosition.position])
  useVirtualizedScrollAnchor({
    anchorRef,
    scrollOffsetRef: offsetRef,
    rows: blocks,
    getRowKey: markdownPreviewScrollAnchorKey,
    getItemElementKey: elementKey,
    itemElementSelector: '[data-preview-block-index][data-preview-block-loaded]',
    scrollElementRef: rootRef,
    virtualizer,
    totalSize: virtualizer.getTotalSize(),
    programmaticScrollMarks: scrollMarks,
    shouldSkipRestore,
    restoreSignal: `${scrollCacheKey}:${revision}`
  })
  useLayoutEffect(
    () => () => {
      const anchor = anchorRef.current
      setWithLRU(anchors, scrollCacheKey, {
        anchor,
        position: previousBlocks.current ? recordPosition(previousBlocks.current, anchor) : null
      })
    },
    [scrollCacheKey]
  )
}

import { useEffect, useState, type RefObject } from 'react'
import type { ScrollViewInstance } from 'react-native'
import { scrollViewElement } from '../../platform/scroll-view-element'
import type { MobileFilePreviewBlocks } from './mobile-file-preview-blocks'

export function useMobileFilePreviewSelection(
  scroll: RefObject<ScrollViewInstance | null>,
  { blocks, text }: MobileFilePreviewBlocks
) {
  const [pinned, setPinned] = useState<number[]>([])
  useEffect(() => {
    const root = scrollViewElement(scroll.current)
    if (!root || blocks.length < 2) {
      return
    }
    const document = root.ownerDocument
    const blockOf = (node: Node | null) => {
      const element = node instanceof Element ? node : node?.parentElement
      const block = element?.closest<HTMLElement>('[data-source-block]')
      return block && root.contains(block) ? block : null
    }
    const update = () => {
      const selection = document.getSelection()
      const anchor = blockOf(selection?.anchorNode ?? null)
      const focus = blockOf(selection?.focusNode ?? null)
      const next = selection?.isCollapsed
        ? []
        : [...new Set([anchor, focus])]
            .filter((block) => block !== null)
            .map((block) => Number(block.dataset.sourceBlock))
      setPinned((current) =>
        current.length === next.length && current.every((index, i) => index === next[i])
          ? current
          : next
      )
    }
    const offset = (node: Node, count: number) => {
      const block = blockOf(node)
      if (!block) {
        return null
      }
      const { start, end } = blocks[Number(block.dataset.sourceBlock)]
      const range = document.createRange()
      range.selectNodeContents(block)
      range.setEnd(node, count)
      return Math.min(end, start + range.toString().length)
    }
    const copy = (event: ClipboardEvent) => {
      const selection = document.getSelection()
      if (
        !selection?.anchorNode ||
        !selection.focusNode ||
        selection.isCollapsed ||
        !event.clipboardData
      ) {
        return
      }
      const anchor = offset(selection.anchorNode, selection.anchorOffset)
      const focus = offset(selection.focusNode, selection.focusOffset)
      if (anchor !== null && focus !== null) {
        // The DOM selection may skip unmounted blocks.
        event.clipboardData.setData(
          'text/plain',
          text.slice(Math.min(anchor, focus), Math.max(anchor, focus))
        )
        event.preventDefault()
      }
    }
    document.addEventListener('selectionchange', update)
    document.addEventListener('copy', copy)
    return () => {
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('copy', copy)
    }
  }, [blocks, scroll, text])
  return pinned
}

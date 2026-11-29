import { useEffect, useState, type RefObject } from 'react'
import type { ScrollViewInstance } from 'react-native'
import { scrollViewElement } from '../../platform/scroll-view-element'
import type { MobileFilePreviewBlocks } from './mobile-file-preview-blocks'
import {
  previewBlockElementOf,
  previewTrackElementOf,
  reconstructMobileFilePreviewSelectionText,
  selectionIntersectsPreviewSource
} from './mobile-file-preview-selection'

function isEditableElement(node: Element | null): boolean {
  if (!node) {
    return false
  }
  if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
    return true
  }
  return node instanceof HTMLElement && node.isContentEditable
}

export function useMobileFilePreviewSelection(
  scroll: RefObject<ScrollViewInstance | null>,
  source: MobileFilePreviewBlocks
): { pinned: number[]; selecting: boolean } {
  const { blocks, text } = source
  const [state, setState] = useState<{ pinned: number[]; selecting: boolean }>({
    pinned: [],
    selecting: false
  })
  useEffect(() => {
    const root = scrollViewElement(scroll.current)
    if (!root || text.length === 0) {
      return
    }
    const doc = root.ownerDocument
    const update = () => {
      const selection = doc.getSelection()
      const selecting = selectionIntersectsPreviewSource(root, selection)
      const nextPinned =
        !selecting || blocks.length < 2
          ? []
          : [
              ...new Set([
                previewBlockElementOf(root, selection?.anchorNode ?? null),
                previewBlockElementOf(root, selection?.focusNode ?? null)
              ])
            ]
              .filter((block) => block !== null)
              .map((block) => Number(block.dataset.sourceBlock))
      setState((current) =>
        current.selecting === selecting &&
        current.pinned.length === nextPinned.length &&
        current.pinned.every((index, i) => index === nextPinned[i])
          ? current
          : { pinned: nextPinned, selecting }
      )
    }
    const copy = (event: ClipboardEvent) => {
      if (blocks.length < 2 || !event.clipboardData) {
        return
      }
      const reconstructed = reconstructMobileFilePreviewSelectionText(
        root,
        source,
        doc.getSelection()
      )
      if (reconstructed !== null) {
        // The DOM selection may skip unmounted blocks.
        event.clipboardData.setData('text/plain', reconstructed)
        event.preventDefault()
      }
    }
    const keydown = (event: KeyboardEvent) => {
      if (
        blocks.length < 2 ||
        event.defaultPrevented ||
        event.altKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== 'a' ||
        isEditableElement(doc.activeElement)
      ) {
        return
      }
      const selection = doc.getSelection()
      const activeInside =
        (doc.activeElement !== null && root.contains(doc.activeElement)) ||
        (selection?.anchorNode !== null &&
          selection?.anchorNode !== undefined &&
          root.contains(selection.anchorNode))
      if (!activeInside) {
        return
      }
      const target = previewTrackElementOf(root) ?? root
      const range = doc.createRange()
      range.selectNodeContents(target)
      selection?.removeAllRanges()
      selection?.addRange(range)
      event.preventDefault()
    }
    doc.addEventListener('selectionchange', update)
    doc.addEventListener('copy', copy)
    doc.addEventListener('keydown', keydown)
    return () => {
      doc.removeEventListener('selectionchange', update)
      doc.removeEventListener('copy', copy)
      doc.removeEventListener('keydown', keydown)
    }
  }, [blocks, scroll, source, text])
  return state
}

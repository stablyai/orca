import { useEffect } from 'react'
import { NATIVE_CHAT_SELECT_ALL_BOUNDARY_SELECTOR } from '../../../../src/shared/native-chat/input/selection/native-chat-select-all-boundary'

export const NATIVE_CHAT_SELECT_ALL_EVENT = 'orca:native-chat-select-all'

function closestBoundary(node: Node | null): Element | null {
  const element = node instanceof Element ? node : node?.parentElement
  return element?.closest(NATIVE_CHAT_SELECT_ALL_BOUNDARY_SELECTOR) ?? null
}

export function installNativeChatSelectAllBoundary(doc: Document): () => void {
  let boundary: Element | null = null
  const rememberPointerBoundary = (event: Event) => {
    boundary = event.target instanceof Node ? closestBoundary(event.target) : null
  }
  const rememberSelectionBoundary = () => {
    const selection = doc.getSelection()
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) {
      return
    }
    const range = selection.getRangeAt(0)
    const start = closestBoundary(range.startContainer)
    if (start && start === closestBoundary(range.endContainer)) {
      boundary = start
    }
  }
  const selectBoundary = () => {
    if (!boundary?.isConnected) {
      return
    }
    const selection = doc.getSelection()
    if (!selection) {
      return
    }
    const range = doc.createRange()
    range.selectNodeContents(boundary)
    selection.removeAllRanges()
    selection.addRange(range)
  }
  doc.addEventListener('pointerdown', rememberPointerBoundary, true)
  doc.addEventListener('selectionchange', rememberSelectionBoundary)
  doc.addEventListener(NATIVE_CHAT_SELECT_ALL_EVENT, selectBoundary)
  return () => {
    doc.removeEventListener('pointerdown', rememberPointerBoundary, true)
    doc.removeEventListener('selectionchange', rememberSelectionBoundary)
    doc.removeEventListener(NATIVE_CHAT_SELECT_ALL_EVENT, selectBoundary)
  }
}

export function useNativeChatSelectAllBoundary(): void {
  useEffect(() => installNativeChatSelectAllBoundary(document), [])
}

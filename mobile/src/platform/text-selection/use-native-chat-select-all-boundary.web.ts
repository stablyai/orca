import { useEffect } from 'react'
import { NATIVE_CHAT_SELECT_ALL_BOUNDARY_SELECTOR } from '../../../../src/shared/native-chat/input/selection/native-chat-select-all-boundary'
import { readOrcaBridgePageChannel } from '../../mobile-web-shell/bridge/page-lifecycle/orca-bridge-page-channel'

export const NATIVE_CHAT_SELECT_ALL_EVENT = 'orca:native-chat-select-all'
export const NATIVE_CHAT_SELECT_ALL_BOUNDARY_ACTIVE_FRAME =
  '{"v":1,"type":"native-chat-select-all-boundary","active":true}'
export const NATIVE_CHAT_SELECT_ALL_BOUNDARY_INACTIVE_FRAME =
  '{"v":1,"type":"native-chat-select-all-boundary","active":false}'

function closestBoundary(node: Node | null): Element | null {
  const element = node instanceof Element ? node : node?.parentElement
  return element?.closest(NATIVE_CHAT_SELECT_ALL_BOUNDARY_SELECTOR) ?? null
}

function androidBridgePostMessage(): ((json: string) => void) | undefined {
  if (!/Android/i.test(globalThis.navigator.userAgent)) {
    return undefined
  }
  const channel = readOrcaBridgePageChannel()
  return channel === null ? undefined : (json) => channel.postMessage(json)
}

export function installNativeChatSelectAllBoundary(
  doc: Document,
  postMessage = androidBridgePostMessage()
): () => void {
  let boundary: Element | null = null
  let published: boolean | null = null
  const setBoundary = (next: Element | null) => {
    boundary = next
    const active = next !== null
    if (published !== active) {
      published = active
      postMessage?.(
        active
          ? NATIVE_CHAT_SELECT_ALL_BOUNDARY_ACTIVE_FRAME
          : NATIVE_CHAT_SELECT_ALL_BOUNDARY_INACTIVE_FRAME
      )
    }
  }
  const rememberPointerBoundary = (event: Event) => {
    setBoundary(event.target instanceof Node ? closestBoundary(event.target) : null)
  }
  const rememberSelectionBoundary = () => {
    const selection = doc.getSelection()
    if (!selection || selection.rangeCount !== 1) {
      setBoundary(null)
      return
    }
    setBoundary(closestBoundary(selection.anchorNode))
  }
  const selectBoundary = (event: Event) => {
    if (!boundary?.isConnected) {
      setBoundary(null)
      return
    }
    const selection = doc.getSelection()
    if (!selection) {
      return
    }
    event.preventDefault()
    const target = boundary
    // Replacing the range dismisses Android's Copy menu. Scope Chromium's own
    // command to the message and restore its read-only state before returning.
    if (
      target instanceof HTMLElement &&
      !target.hasAttribute('contenteditable') &&
      typeof doc.execCommand === 'function'
    ) {
      try {
        target.contentEditable = 'true'
        target.focus({ preventScroll: true })
        if (
          doc.activeElement === target &&
          doc.execCommand('selectAll') &&
          !selection.isCollapsed &&
          target.contains(selection.anchorNode) &&
          target.contains(selection.focusNode)
        ) {
          return
        }
      } catch {
        // A WebView may expose the command but reject it. Keep the range fallback scoped.
      } finally {
        target.removeAttribute('contenteditable')
      }
    }
    const range = doc.createRange()
    range.selectNodeContents(target)
    selection.removeAllRanges()
    selection.addRange(range)
  }
  setBoundary(null)
  doc.addEventListener('pointerdown', rememberPointerBoundary, true)
  doc.addEventListener('focusin', rememberPointerBoundary, true)
  doc.addEventListener('selectionchange', rememberSelectionBoundary)
  doc.addEventListener(NATIVE_CHAT_SELECT_ALL_EVENT, selectBoundary)
  return () => {
    doc.removeEventListener('pointerdown', rememberPointerBoundary, true)
    doc.removeEventListener('focusin', rememberPointerBoundary, true)
    doc.removeEventListener('selectionchange', rememberSelectionBoundary)
    doc.removeEventListener(NATIVE_CHAT_SELECT_ALL_EVENT, selectBoundary)
    setBoundary(null)
  }
}

export function useNativeChatSelectAllBoundary(): void {
  useEffect(() => installNativeChatSelectAllBoundary(document), [])
}

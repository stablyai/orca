import { hasConversationReferenceDragData } from './conversation-reference-drag'

const DROP_LAYER_SELECTOR = '[data-ai-vault-session-drop-layer="true"]'
const COMPOSER_DROP_SELECTOR = '[data-conversation-reference-drop]'
const handledReferenceDropEvents = new WeakSet<Event>()

function containsPoint(element: Element, point: { x: number; y: number }): boolean {
  const rect = element.getBoundingClientRect()
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    point.x >= rect.left &&
    point.x <= rect.right &&
    point.y >= rect.top &&
    point.y <= rect.bottom
  )
}

function topmostVisibleSurfaceAt(point: { x: number; y: number }): Element | null | undefined {
  const elements = document.elementsFromPoint?.(point.x, point.y)
  if (elements && elements.length > 0) {
    for (const element of elements) {
      if (element.closest(DROP_LAYER_SELECTOR) || element.closest('[inert], [hidden]')) {
        continue
      }
      return element
    }
    return null
  }
  const single = document.elementFromPoint?.(point.x, point.y)
  if (single) {
    if (single.closest(DROP_LAYER_SELECTOR) || single.closest('[inert], [hidden]')) {
      return undefined
    }
    return single
  }
  return undefined
}

export function conversationReferenceDropTarget(point: {
  x: number
  y: number
}): HTMLElement | null {
  const topElement = topmostVisibleSurfaceAt(point)
  if (topElement !== undefined) {
    const composer = topElement?.closest<HTMLElement>(COMPOSER_DROP_SELECTOR) ?? null
    if (!composer || composer.closest('[inert], [hidden]') || !containsPoint(composer, point)) {
      return null
    }
    return composer
  }
  for (const element of document.querySelectorAll<HTMLElement>(COMPOSER_DROP_SELECTOR)) {
    // Why: a hidden retained pane can keep its box while measuring, stacked under the shown one.
    if (element.closest('[inert], [hidden]')) {
      continue
    }
    if (containsPoint(element, point)) {
      return element
    }
  }
  return null
}

export function forwardConversationReferenceDrop(event: DragEvent): boolean {
  if (handledReferenceDropEvents.has(event)) {
    return true
  }
  if (!hasConversationReferenceDragData(event.dataTransfer)) {
    return false
  }
  const composer = conversationReferenceDropTarget({ x: event.clientX, y: event.clientY })
  if (!composer) {
    return false
  }
  handledReferenceDropEvents.add(event)
  if (!(event.target instanceof Node) || !composer.contains(event.target)) {
    event.preventDefault()
    event.stopPropagation()
    const forwarded = new DragEvent('drop', {
      bubbles: true,
      cancelable: true,
      dataTransfer: event.dataTransfer,
      clientX: event.clientX,
      clientY: event.clientY
    })
    if (!forwarded.dataTransfer && event.dataTransfer) {
      Object.defineProperty(forwarded, 'dataTransfer', { value: event.dataTransfer })
    }
    handledReferenceDropEvents.add(forwarded)
    composer.dispatchEvent(forwarded)
  }
  return true
}

// Mirrors the page world's frame walk in browser-composed-tree-script.ts, so both worlds resolve the same node.
// Why: frame nodes belong to another realm, so node types are compared instead of instanceof.
const ELEMENT_NODE = 1
const DOCUMENT_NODE = 9
const DOCUMENT_FRAGMENT_NODE = 11

export type ViewportRect = { x: number; y: number; width: number; height: number }

const isDocumentNode = (value: unknown): value is Document =>
  typeof value === 'object' &&
  value !== null &&
  'nodeType' in value &&
  value.nodeType === DOCUMENT_NODE

// Cross-origin frames throw or hide their document, so they stay opaque.
function sameOriginFrameDocument(element: Element): Document | null {
  if (element.localName !== 'iframe' && element.localName !== 'frame') {
    return null
  }
  try {
    const doc = 'contentDocument' in element ? element.contentDocument : null
    return isDocumentNode(doc) ? doc : null
  } catch {
    return null
  }
}

/** The frames from a node's document up to this one, innermost first; null unless each is connected and really hosts it. */
export function frameChain(node: Node): Element[] | null {
  const frames: Element[] = []
  let doc: Document | null = node.ownerDocument
  while (doc !== document) {
    const view = doc && doc.nodeType === DOCUMENT_NODE ? doc.defaultView : null
    const frame: Element | null = view ? view.frameElement : null
    if (
      !frame ||
      frame.nodeType !== ELEMENT_NODE ||
      !frame.isConnected ||
      sameOriginFrameDocument(frame) !== doc
    ) {
      return null
    }
    frames.push(frame)
    doc = frame.ownerDocument
  }
  return frames
}

// Where a frame's viewport starts in its parent's viewport. getComputedStyle resolves against the element's own document.
function frameContentOffset(frame: Element): { x: number; y: number } {
  const rect = frame.getBoundingClientRect()
  const style = window.getComputedStyle(frame)
  const px = (value: string): number => Number.parseFloat(value) || 0
  return {
    x: rect.left + px(style.borderLeftWidth) + px(style.paddingLeft),
    y: rect.top + px(style.borderTopWidth) + px(style.paddingTop)
  }
}

export function topViewportRect(element: Element, frames: readonly Element[]): ViewportRect {
  const rect = element.getBoundingClientRect()
  let x = rect.x
  let y = rect.y
  for (const frame of frames) {
    const offset = frameContentOffset(frame)
    x += offset.x
    y += offset.y
  }
  return { x, y, width: rect.width, height: rect.height }
}

/**
 * Hit testing stops at shadow hosts and frames; open roots and same-origin frame documents are entered.
 * A frame's own html or body is its background, so the frame itself stays the hit there.
 */
export function deepElementFromPoint(pointX: number, pointY: number): Element | null {
  let x = pointX
  let y = pointY
  let element = document.elementFromPoint(x, y)
  try {
    while (element) {
      let inner: Element | null
      const shadow = element.shadowRoot
      if (shadow && shadow.nodeType === DOCUMENT_FRAGMENT_NODE) {
        inner = shadow.elementFromPoint(x, y)
      } else {
        const doc = sameOriginFrameDocument(element)
        if (!doc) {
          break
        }
        const offset = frameContentOffset(element)
        x -= offset.x
        y -= offset.y
        inner = doc.elementFromPoint(x, y)
        if (inner && (inner.localName === 'html' || inner.localName === 'body')) {
          const bgShadow = inner.shadowRoot
          const shadowHit =
            bgShadow && bgShadow.nodeType === DOCUMENT_FRAGMENT_NODE
              ? bgShadow.elementFromPoint(x, y)
              : null
          if (!shadowHit || shadowHit === inner) {
            break
          }
          inner = shadowHit
        }
      }
      if (!inner || inner === element) {
        break
      }
      element = inner
    }
  } catch {
    // Page-named form controls can shadow shadowRoot; keep the deepest real hit.
  }
  return element
}

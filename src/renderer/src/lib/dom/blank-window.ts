/** Opens a blank same-origin child window; main admits only the frame names it knows. */
export function openBlankWindow(frameName: string): Window | null {
  return window.open('about:blank', frameName)
}

/** Unlike `instanceof Node`, also true for nodes in a blank child window, which has its own DOM classes. */
export function isDomNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && 'nodeType' in value
}

export function isDomElement(value: unknown): value is Element {
  return isDomNode(value) && value.nodeType === Node.ELEMENT_NODE
}

/** Makes `to`'s attributes match `from`'s; inline handlers never come along. */
export function copyRootAttributes(from: HTMLElement, to: HTMLElement): void {
  for (const name of to.getAttributeNames()) {
    if (!from.hasAttribute(name)) {
      to.removeAttribute(name)
    }
  }
  for (const { name, value } of from.attributes) {
    if (!name.startsWith('on')) {
      to.setAttribute(name, value)
    }
  }
}

function isPageStyle(node: Node): node is HTMLElement {
  return node instanceof HTMLLinkElement
    ? node.rel === 'stylesheet'
    : node instanceof HTMLStyleElement
}

const PAGE_STYLES = 'link[rel="stylesheet"], style'

function copyStyle(style: HTMLElement, target: Document, before?: HTMLElement): HTMLElement {
  const copy = target.importNode(style, true)
  if (style instanceof HTMLLinkElement) {
    copy.setAttribute('href', style.href)
  }
  target.head.insertBefore(copy, before ?? null)
  return copy
}

/** Dresses a blank same-origin window like this page; resolves once its stylesheets load. */
export function copyPageStyles(
  target: Document,
  copies = new Map<Node, HTMLElement>()
): Promise<unknown> {
  // Applies to everything added after it: the copy can never run code or load a frame.
  const policy = target.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content = "script-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'"
  target.head.append(policy)
  copyRootAttributes(document.documentElement, target.documentElement)
  copyRootAttributes(document.body, target.body)
  const loading: Promise<unknown>[] = []
  for (const style of document.querySelectorAll<HTMLElement>(PAGE_STYLES)) {
    const copy = copyStyle(style, target)
    copies.set(style, copy)
    if (style instanceof HTMLLinkElement) {
      loading.push(
        new Promise((resolve, reject) => {
          copy.addEventListener('load', resolve, { once: true })
          copy.addEventListener('error', reject, { once: true })
        })
      )
    }
  }
  return Promise.all(loading)
}

/** Keeps the copies in step as this page adds, removes or rewrites styles (lazy CSS, hot reload). */
export function followPageStyles(target: Document, copies: Map<Node, HTMLElement>): () => void {
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.removedNodes) {
        copies.get(node)?.remove()
        copies.delete(node)
      }
      for (const node of record.addedNodes) {
        if (isPageStyle(node)) {
          // Cascade order decides ties, so the copy goes where the page put the original.
          const styles = [...document.querySelectorAll<HTMLElement>(PAGE_STYLES)]
          const next = styles.slice(styles.indexOf(node) + 1).find((style) => copies.has(style))
          copies.set(node, copyStyle(node, target, next && copies.get(next)))
        }
      }
      const owner = record.type === 'characterData' ? record.target.parentNode : record.target
      const copy = owner && copies.get(owner)
      if (copy && owner instanceof HTMLStyleElement) {
        copy.textContent = owner.textContent
      }
    }
  })
  observer.observe(document.head, { childList: true, subtree: true, characterData: true })
  // Some libraries append their styles to body; its whole subtree would wake this on every render.
  observer.observe(document.body, { childList: true })
  return () => observer.disconnect()
}

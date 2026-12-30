/** Opens a blank same-origin child window; main admits only the frame names it knows. */
export function openBlankWindow(frameName: string): Window | null {
  return window.open('about:blank', frameName)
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

/** Dresses a blank same-origin window like this page; resolves once its stylesheets load. */
export function copyPageStyles(target: Document): Promise<unknown> {
  // Applies to everything added after it: the copy can never run code or load a frame.
  const policy = target.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content = "script-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'"
  target.head.append(policy)
  copyRootAttributes(document.documentElement, target.documentElement)
  copyRootAttributes(document.body, target.body)
  const loading: Promise<unknown>[] = []
  for (const style of document.querySelectorAll<HTMLElement>('link[rel="stylesheet"], style')) {
    const copy = target.importNode(style, true)
    if (style instanceof HTMLLinkElement) {
      copy.setAttribute('href', style.href)
      loading.push(
        new Promise((resolve, reject) => {
          copy.addEventListener('load', resolve, { once: true })
          copy.addEventListener('error', reject, { once: true })
        })
      )
    }
    target.head.append(copy)
  }
  return Promise.all(loading)
}

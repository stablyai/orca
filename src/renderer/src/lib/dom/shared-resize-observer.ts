const callbacksByElement = new Map<Element, Set<() => void>>()
let sharedObserver: ResizeObserver | null = null

function getSharedResizeObserver(): ResizeObserver | null {
  if (typeof ResizeObserver === 'undefined') {
    return null
  }
  if (!sharedObserver) {
    sharedObserver = new ResizeObserver((entries) => {
      const invoked = new Set<() => void>()
      for (const entry of entries) {
        const callbacks = callbacksByElement.get(entry.target)
        if (!callbacks) {
          continue
        }
        for (const callback of callbacks) {
          if (!invoked.has(callback)) {
            invoked.add(callback)
            callback()
          }
        }
      }
    })
  }
  return sharedObserver
}

/** Shares a single ResizeObserver across mounted elements and disconnects it when idle. */
export function observeElementResize(element: Element, callback: () => void): () => void {
  const observer = getSharedResizeObserver()
  if (!observer) {
    return () => {}
  }
  let callbacks = callbacksByElement.get(element)
  if (!callbacks) {
    callbacks = new Set()
    callbacksByElement.set(element, callbacks)
    observer.observe(element)
  }
  callbacks.add(callback)
  let disposed = false
  return () => {
    if (disposed) {
      return
    }
    disposed = true
    const current = callbacksByElement.get(element)
    if (!current) {
      return
    }
    current.delete(callback)
    if (current.size === 0) {
      callbacksByElement.delete(element)
      sharedObserver?.unobserve(element)
      if (callbacksByElement.size === 0) {
        sharedObserver?.disconnect()
        sharedObserver = null
      }
    }
  }
}

export function observeElementsResize(
  elements: Iterable<Element>,
  callback: () => void
): () => void {
  const disposers: (() => void)[] = []
  for (const element of elements) {
    disposers.push(observeElementResize(element, callback))
  }
  return () => {
    for (const dispose of disposers) {
      dispose()
    }
  }
}

const PATH_ATTRIBUTE = 'data-modal-blur-path'
const PART_ATTRIBUTE = 'data-modal-blur-part'
// A chat's tab body lies over its transcript, and a blurred layer there re-filters along with it.
const PATH_END_SELECTOR =
  '.app-layout :is([data-native-chat-window], [data-bot-group-window], [data-active-chat-surface] > [data-tab-group-body-id])'

/** Marks the way from the app layout down to each transcript's rows, and each part beside it, so
 *  main.css blurs every part on its own: a streaming reply then re-filters one row, not the layout.
 *  Parts are marked one by one because a `path > *` rule restyles the whole app on each toggle. */
export function createModalBlurPath(doc: Document): { sync: (blurred: boolean) => void } {
  const path = new Set<Element>()
  const parts = new Set<Element>()
  const markParts = (nodes: Node[]): void => {
    const found: Element[] = []
    for (const node of nodes) {
      if (!(node instanceof Element) || !node.isConnected || path.has(node)) {
        continue
      }
      // A box-less wrapper cannot be filtered, so its children are the parts.
      if (getComputedStyle(node).display === 'contents') {
        observer.observe(node, { childList: true })
        nodes.push(...node.children)
      } else {
        found.push(node)
      }
    }
    // Written after every read, so marking does not force a restyle per element.
    for (const element of found) {
      parts.add(element)
      element.setAttribute(PART_ATTRIBUTE, '')
    }
  }
  const observer = new MutationObserver((records) => {
    // A long reply swaps rows out while the modal stays open; holding them would keep them in memory.
    for (const part of parts) {
      if (!part.isConnected) {
        part.removeAttribute(PART_ATTRIBUTE)
        parts.delete(part)
      }
    }
    markParts(records.flatMap((record) => [...record.addedNodes]))
  })
  return {
    sync: (blurred) => {
      if (!blurred) {
        observer.disconnect()
        path.forEach((element) => element.removeAttribute(PATH_ATTRIBUTE))
        parts.forEach((element) => element.removeAttribute(PART_ATTRIBUTE))
        path.clear()
        parts.clear()
      } else if (path.size === 0) {
        for (const end of doc.querySelectorAll(PATH_END_SELECTOR)) {
          let element: Element | null = end
          while (element && !element.matches('.app-layout') && !path.has(element)) {
            path.add(element)
            element = element.parentElement
          }
        }
        markParts([...path].flatMap((element) => [...element.children]))
        for (const element of path) {
          element.setAttribute(PATH_ATTRIBUTE, '')
          observer.observe(element, { childList: true })
        }
      }
    }
  }
}

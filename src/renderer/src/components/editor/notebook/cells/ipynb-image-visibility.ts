type VisibilityListener = (isVisible: boolean) => void

type RootObserver = {
  observer: IntersectionObserver
  listeners: Map<Element, VisibilityListener>
}

const IPYNB_VIEWPORT_SELECTOR = '[data-ipynb-viewport]'
const IPYNB_IMAGE_ROOT_MARGIN = '400px 0px'

const rootObservers = new Map<Element | null, RootObserver>()

function getOrCreateRootObserver(root: Element | null): RootObserver {
  const existing = rootObservers.get(root)
  if (existing) {
    return existing
  }
  const listeners = new Map<Element, VisibilityListener>()
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        // Why: a pane hidden with display:none reports every image as offscreen. Unloading them
        // would collapse the notebook and lose its scroll position when the pane is shown again.
        if (!entry.isIntersecting && entry.target.getClientRects().length === 0) {
          continue
        }
        listeners.get(entry.target)?.(entry.isIntersecting)
      }
    },
    { root, rootMargin: IPYNB_IMAGE_ROOT_MARGIN }
  )
  const group: RootObserver = { observer, listeners }
  rootObservers.set(root, group)
  return group
}

/** Defers offscreen notebook image loads and cache pins until the element nears the scroll viewport. */
export function observeIpynbImageVisibility(
  element: Element,
  listener: VisibilityListener
): () => void {
  if (typeof IntersectionObserver !== 'function') {
    listener(true)
    return () => {}
  }
  const root = element.closest(IPYNB_VIEWPORT_SELECTOR)
  const group = getOrCreateRootObserver(root)
  group.listeners.set(element, listener)
  group.observer.observe(element)
  return () => {
    group.listeners.delete(element)
    group.observer.unobserve(element)
    if (group.listeners.size === 0) {
      group.observer.disconnect()
      rootObservers.delete(root)
    }
  }
}

import { reportBrowserPageFitScale } from './browser-page-fit-scale-report'

export type BrowserPageBoxSize = { width: number; height: number }

export type BrowserPageViewportScrollState = {
  scrollLeft: number
  scrollTop: number
  maxScrollLeft: number
  maxScrollTop: number
}

export function readBrowserPageViewportScrollState(
  scroller: HTMLElement
): BrowserPageViewportScrollState {
  return {
    scrollLeft: Math.max(0, scroller.scrollLeft),
    scrollTop: Math.max(0, scroller.scrollTop),
    maxScrollLeft: Math.max(0, scroller.scrollWidth - scroller.clientWidth),
    maxScrollTop: Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  }
}

export function subscribeBrowserPageViewportScroll(
  scroller: HTMLDivElement | null,
  listener: () => void
): () => void {
  if (!scroller) {
    return () => {}
  }
  scroller.addEventListener('scroll', listener, { passive: true })
  return () => scroller.removeEventListener('scroll', listener)
}

export type BrowserPageBoxElements = {
  content: HTMLDivElement
  scroller: HTMLDivElement
}

/** Divides the preset's window-DIP size by the live UI zoom factor (see `main.css`). */
export const BROWSER_PAGE_PRESET_VIEWPORT_CLASS_NAME = 'browser-page-preset-viewport'

const screencastFitObservers = new Map<string, ResizeObserver>()

// CDP presets use window DIP while UI zoom changes CSS pixels; divide the host box to avoid unpainted strips.
export function applyViewportPresetSizeStyles(
  viewport: BrowserPageBoxElements,
  size: BrowserPageBoxSize | null,
  options?: { fitToScroller?: boolean }
): void {
  if (size) {
    viewport.content.style.setProperty('--browser-page-viewport-width', `${size.width}px`)
    viewport.content.style.setProperty('--browser-page-viewport-height', `${size.height}px`)
    // Why: an inline width/height would outrank the class rule's zoom division.
    viewport.content.style.removeProperty('width')
    viewport.content.style.removeProperty('height')
    viewport.content.classList.add(BROWSER_PAGE_PRESET_VIEWPORT_CLASS_NAME)
  } else {
    viewport.content.classList.remove(BROWSER_PAGE_PRESET_VIEWPORT_CLASS_NAME)
    viewport.content.style.removeProperty('--browser-page-viewport-width')
    viewport.content.style.removeProperty('--browser-page-viewport-height')
    viewport.content.style.width = '100%'
    viewport.content.style.height = '100%'
  }
  if (options?.fitToScroller && size) {
    viewport.scroller.style.overflow = 'hidden'
    // Reset any scroll offset left by a desktop preset so the scaled guest stays pinned at (0, 0).
    viewport.scroller.scrollLeft = 0
    viewport.scroller.scrollTop = 0
    updateScreencastFitTransform(viewport)
    return
  }
  clearScreencastFitTransform(viewport.content)
  reportBrowserPageFitScale(viewport.content, 1)
  viewport.scroller.style.overflow = size ? 'auto' : ''
}

function updateScreencastFitTransform(viewport: BrowserPageBoxElements): void {
  const availW = viewport.scroller.clientWidth
  const availH = viewport.scroller.clientHeight
  const contentW = viewport.content.offsetWidth
  const contentH = viewport.content.offsetHeight
  const fitScale =
    availW > 0 && availH > 0 && contentW > 0 && contentH > 0
      ? Math.min(1, availW / contentW, availH / contentH)
      : 1
  if (fitScale < 1) {
    viewport.content.style.marginLeft = '0'
    viewport.content.style.marginRight = '0'
    viewport.content.style.transformOrigin = 'top left'
    viewport.content.style.transform = `scale(${fitScale})`
  } else {
    clearScreencastFitTransform(viewport.content)
  }
  reportBrowserPageFitScale(viewport.content, fitScale)
}

function clearScreencastFitTransform(content: HTMLDivElement): void {
  content.style.removeProperty('transform')
  content.style.removeProperty('transform-origin')
  content.style.removeProperty('margin-left')
  content.style.removeProperty('margin-right')
}

export function disconnectScreencastFitObserver(browserPageId: string): void {
  const observer = screencastFitObservers.get(browserPageId)
  if (observer) {
    observer.disconnect()
    screencastFitObservers.delete(browserPageId)
  }
}

export function syncScreencastFitObserver(
  browserPageId: string,
  viewport: BrowserPageBoxElements,
  active: boolean,
  onResize: () => void
): void {
  if (!active || typeof ResizeObserver === 'undefined') {
    disconnectScreencastFitObserver(browserPageId)
    return
  }
  if (!screencastFitObservers.has(browserPageId)) {
    const observer = new ResizeObserver(onResize)
    observer.observe(viewport.scroller)
    screencastFitObservers.set(browserPageId, observer)
  }
}

export function syncBrowserPageBoxSizeStyles(
  browserPageId: string,
  viewport: BrowserPageBoxElements,
  screencastSize: BrowserPageBoxSize | undefined,
  fallbackSize: BrowserPageBoxSize | null,
  flushLayout: boolean,
  getCurrent: () => { viewport: BrowserPageBoxElements; screencastSize: BrowserPageBoxSize } | null
): void {
  const fitToScroller = screencastSize !== undefined
  applyViewportPresetSizeStyles(viewport, screencastSize ?? fallbackSize, { fitToScroller })
  // Flush layout only on screencast clear (fitToScroller already read offsetWidth) so hidden tabs restore immediately.
  if (flushLayout && !fitToScroller) {
    void viewport.content.offsetWidth
  }
  syncScreencastFitObserver(browserPageId, viewport, fitToScroller, () => {
    const current = getCurrent()
    if (current) {
      updateScreencastFitTransform(current.viewport)
    }
  })
}

export function updateBrowserPageBoxSizeMap(
  sizes: Map<string, BrowserPageBoxSize>,
  browserPageId: string,
  size: BrowserPageBoxSize | null
): boolean {
  const existing = sizes.get(browserPageId)
  if (size === null) {
    if (existing === undefined) {
      return false
    }
    sizes.delete(browserPageId)
    return true
  }
  if (existing && existing.width === size.width && existing.height === size.height) {
    return false
  }
  sizes.set(browserPageId, size)
  return true
}

export function handleScreencastViewportApplied(
  event: { browserPageId: string; size: BrowserPageBoxSize | null; token?: string },
  setSize: (browserPageId: string, size: BrowserPageBoxSize | null) => void,
  sendReady?: (token: string) => void
): void {
  setSize(event.browserPageId, event.size)
  if (!event.token || !sendReady) {
    return
  }
  const token = event.token
  // Hidden windows throttle both rAF and setTimeout; layout is already flushed synchronously, so ack immediately.
  if (typeof document !== 'undefined' && document.hidden) {
    queueMicrotask(() => sendReady(token))
    return
  }
  let sent = false
  const once = (): void => {
    if (sent) {
      return
    }
    sent = true
    clearTimeout(fallback)
    sendReady(token)
  }
  const fallback = setTimeout(once, 32)
  requestAnimationFrame(once)
}

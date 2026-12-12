import { setBrowserGuestVisible } from '../browser-guest-activity'
import { OFFSCREEN_ANIMATION_ATTRIBUTE } from '@/lib/window-activity/offscreen-animation-pause'
import {
  getBrowserPageChromeInsetHeight,
  rememberBrowserPageChromeInsetHeight
} from './browser-page-chrome-inset-heights'
import {
  applyViewportPresetSizeStyles,
  BROWSER_PAGE_PRESET_VIEWPORT_CLASS_NAME,
  disconnectScreencastFitObserver,
  syncBrowserPageBoxSizeStyles,
  updateBrowserPageBoxSizeMap,
  type BrowserPageBoxSize
} from './browser-page-viewport-box-sizing'

export { applyViewportPresetSizeStyles, BROWSER_PAGE_PRESET_VIEWPORT_CLASS_NAME }

// Keep guests in stable overlay-slot parents across chrome unmounts; Electron destroys them on DOM removal/reparenting.
import { retireBrowserGuestMetadata } from '../metadata/browser-guest-metadata-cache'

const slotViewportRoots = new Map<string, HTMLDivElement>()

/** Lays docked DevTools out below the page when the dock says bottom, beside it otherwise. */
export const BROWSER_DEVTOOLS_DOCK_SPLIT_CLASS_NAME =
  'flex min-h-0 min-w-0 flex-1 has-[>[data-browser-devtools-dock=bottom]]:flex-col'

type BrowserPageViewport = {
  shell: HTMLDivElement
  chromeInset: HTMLDivElement
  /** Holds the page container and, while docked, DevTools below or beside it. */
  devToolsSplit: HTMLDivElement
  container: HTMLDivElement
  scroller: HTMLDivElement
  content: HTMLDivElement
}

export type BrowserPageViewportScrollState = {
  scrollLeft: number
  scrollTop: number
  maxScrollLeft: number
  maxScrollTop: number
}

const browserPageViewports = new Map<string, BrowserPageViewport>()

const browserPageViewportPresetSizes = new Map<string, BrowserPageBoxSize>()
// An agent's size outlives pane remounts until the page's next load or a user preset clears it.
const browserPageAgentViewportSizes = new Map<string, BrowserPageBoxSize>()
// An active screencast's size outlives dom-ready navigations until the stream releases or stops.
const browserPageScreencastViewportSizes = new Map<string, BrowserPageBoxSize>()

const slotRootListeners = new Map<string, Set<() => void>>()

/** Set on a workspace's slot root; page boxes leave this much room on their right. */
export const BROWSER_SIDE_PANEL_WIDTH_VARIABLE = '--browser-side-panel-width'

function retireViewportGuests(root: HTMLElement): void {
  for (const webview of root.querySelectorAll<Electron.WebviewTag>('webview')) {
    retireBrowserGuestMetadata(webview)
  }
}

function notifySlotRootListeners(workspaceTabId: string): void {
  for (const listener of slotRootListeners.get(workspaceTabId) ?? []) {
    listener()
  }
}

export function registerBrowserOverlaySlotViewport(
  workspaceTabId: string,
  element: HTMLDivElement | null
): void {
  const previous = slotViewportRoots.get(workspaceTabId)
  if (element) {
    slotViewportRoots.set(workspaceTabId, element)
    if (previous && previous !== element) {
      retireViewportGuests(previous)
    }
    notifySlotRootListeners(workspaceTabId)
    return
  }
  slotViewportRoots.delete(workspaceTabId)
  if (previous) {
    retireViewportGuests(previous)
  }
  // Subscribers outlive the root; notify them on removal so they can observe its replacement.
  notifySlotRootListeners(workspaceTabId)
}

export function getBrowserOverlaySlotViewport(workspaceTabId: string): HTMLDivElement | null {
  return slotViewportRoots.get(workspaceTabId) ?? null
}

export function subscribeBrowserOverlaySlotViewport(
  workspaceTabId: string,
  listener: () => void
): () => void {
  let listeners = slotRootListeners.get(workspaceTabId)
  if (!listeners) {
    listeners = new Set()
    slotRootListeners.set(workspaceTabId, listeners)
  }
  const ownedListeners = listeners
  ownedListeners.add(listener)
  return () => {
    ownedListeners.delete(listener)
    // Unsubscribe only from the owned Set; a newer one may already occupy the same tab key.
    if (ownedListeners.size === 0 && slotRootListeners.get(workspaceTabId) === ownedListeners) {
      slotRootListeners.delete(workspaceTabId)
    }
  }
}

export function getBrowserPageViewportContainer(browserPageId: string): HTMLDivElement | null {
  return browserPageViewports.get(browserPageId)?.container ?? null
}

export function ensureBrowserPageViewport(
  browserPageId: string,
  workspaceTabId: string
): BrowserPageViewport | null {
  const root = slotViewportRoots.get(workspaceTabId)
  const existing = browserPageViewports.get(browserPageId)
  if (existing) {
    if (!root || existing.shell.parentElement === root) {
      return existing
    }
    // Why: a remounted slot strands this shell after Electron destroys its detached guest (STA-3228).
    disconnectScreencastFitObserver(browserPageId)
    retireViewportGuests(existing.shell)
    existing.shell.remove()
    browserPageViewports.delete(browserPageId)
  }
  if (!root) {
    return null
  }
  const shell = document.createElement('div')
  shell.dataset.browserPageViewportId = browserPageId
  shell.className = 'absolute inset-0 flex min-h-0 flex-col'
  shell.style.display = 'none'
  shell.inert = true
  shell.setAttribute('aria-hidden', 'true')

  const chromeInset = document.createElement('div')
  chromeInset.dataset.browserPageChromeInset = ''
  chromeInset.className = 'shrink-0'
  const rememberedInsetHeight = getBrowserPageChromeInsetHeight(browserPageId)
  if (rememberedInsetHeight !== null) {
    chromeInset.style.height = `${rememberedInsetHeight}px`
  }

  const devToolsSplit = document.createElement('div')
  devToolsSplit.className = BROWSER_DEVTOOLS_DOCK_SPLIT_CLASS_NAME
  // Room for an extension side panel, which the workspace slot sets while one shows.
  devToolsSplit.style.marginRight = `var(${BROWSER_SIDE_PANEL_WIDTH_VARIABLE}, 0px)`

  const container = document.createElement('div')
  container.dataset.browserPageContainer = ''
  container.className = 'relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background'

  const scroller = document.createElement('div')
  scroller.dataset.browserPageScroller = ''
  scroller.className = 'scrollbar-sleek relative min-h-0 min-w-0 flex-1 overflow-hidden'

  const content = document.createElement('div')
  content.dataset.browserPageContent = ''
  content.className = 'relative mx-auto'

  scroller.appendChild(content)
  container.appendChild(scroller)
  devToolsSplit.appendChild(container)

  shell.append(chromeInset, devToolsSplit)
  root.appendChild(shell)

  const viewport = { shell, chromeInset, devToolsSplit, container, scroller, content }
  browserPageViewports.set(browserPageId, viewport)
  syncBrowserPageBoxStyles(browserPageId, viewport)
  return viewport
}

function syncBrowserPageBoxStyles(
  browserPageId: string,
  viewport: Pick<BrowserPageViewport, 'content' | 'scroller'>,
  flushLayout = false
): void {
  const fallbackSize =
    browserPageAgentViewportSizes.get(browserPageId) ??
    browserPageViewportPresetSizes.get(browserPageId) ??
    null
  syncBrowserPageBoxSizeStyles(
    browserPageId,
    viewport,
    browserPageScreencastViewportSizes.get(browserPageId),
    fallbackSize,
    flushLayout,
    () => {
      const current = browserPageViewports.get(browserPageId)
      const active = browserPageScreencastViewportSizes.get(browserPageId)
      return current && active ? { viewport: current, screencastSize: active } : null
    }
  )
}

function rememberSize(
  sizes: Map<string, BrowserPageBoxSize>,
  browserPageId: string,
  size: BrowserPageBoxSize | null,
  flushLayout = false
): void {
  if (!updateBrowserPageBoxSizeMap(sizes, browserPageId, size)) {
    return
  }
  const viewport = browserPageViewports.get(browserPageId)
  if (viewport) {
    syncBrowserPageBoxStyles(browserPageId, viewport, flushLayout)
  }
}

export function setBrowserPageViewportPresetSize(
  browserPageId: string,
  size: { width: number; height: number } | null
): void {
  rememberSize(browserPageViewportPresetSizes, browserPageId, size)
}

/** An agent's viewport sizes the box ahead of the user's preset until cleared. */
export function setBrowserPageAgentViewportSize(
  browserPageId: string,
  size: { width: number; height: number } | null
): void {
  rememberSize(browserPageAgentViewportSizes, browserPageId, size)
}

/** A remote screencast's viewport sizes the webview box ahead of agent/user presets until cleared. */
export function setBrowserPageScreencastViewportSize(
  browserPageId: string,
  size: { width: number; height: number } | null
): void {
  rememberSize(browserPageScreencastViewportSizes, browserPageId, size, true)
}

export function clearBrowserPageViewportPresetSize(browserPageId: string): void {
  const hadAgent = updateBrowserPageBoxSizeMap(browserPageAgentViewportSizes, browserPageId, null)
  const hadPreset = updateBrowserPageBoxSizeMap(browserPageViewportPresetSizes, browserPageId, null)
  const viewport = hadAgent || hadPreset ? browserPageViewports.get(browserPageId) : undefined
  if (viewport) {
    syncBrowserPageBoxStyles(browserPageId, viewport)
  }
}

export function scrollBrowserPageViewport(
  browserPageId: string,
  deltaX: number,
  deltaY: number
): void {
  const scroller = browserPageViewports.get(browserPageId)?.scroller
  if (!scroller) {
    return
  }
  scroller.scrollLeft += deltaX
  scroller.scrollTop += deltaY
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

export function removeBrowserPageViewport(browserPageId: string): void {
  disconnectScreencastFitObserver(browserPageId)
  browserPageScreencastViewportSizes.delete(browserPageId)
  const viewport = browserPageViewports.get(browserPageId)
  if (viewport) {
    retireViewportGuests(viewport.shell)
    viewport.shell.remove()
    browserPageViewports.delete(browserPageId)
  }
}

export type BrowserPageViewportLayout = {
  paintable: boolean
  active: boolean
}

export function applyBrowserPageViewportLayout(
  browserPageId: string,
  layout: BrowserPageViewportLayout
): void {
  setBrowserGuestVisible(browserPageId, layout.paintable && layout.active)
  const viewport = browserPageViewports.get(browserPageId)
  if (!viewport) {
    return
  }
  if (!layout.paintable) {
    viewport.shell.style.display = 'none'
    viewport.shell.inert = true
    viewport.shell.setAttribute('aria-hidden', 'true')
    return
  }
  viewport.shell.inert = !layout.active
  if (layout.active) {
    viewport.shell.removeAttribute('aria-hidden')
  } else {
    viewport.shell.setAttribute('aria-hidden', 'true')
  }
  viewport.shell.style.display = 'flex'
  viewport.shell.style.opacity = layout.active ? '1' : '0'
  // At opacity 0 its loops (the agent glow) would still draw every frame.
  viewport.shell.toggleAttribute(OFFSCREEN_ANIMATION_ATTRIBUTE, !layout.active)
  viewport.shell.style.pointerEvents = layout.active ? 'auto' : 'none'
  viewport.shell.style.zIndex = layout.active ? '1' : '0'
}

export function syncBrowserPageChromeInset(browserPageId: string, heightPx: number): void {
  const insetHeight = rememberBrowserPageChromeInsetHeight(browserPageId, heightPx)
  const viewport = browserPageViewports.get(browserPageId)
  if (!viewport) {
    return
  }
  viewport.chromeInset.style.height = `${insetHeight}px`
}

export function parkBrowserPageViewport(browserPageId: string): void {
  setBrowserGuestVisible(browserPageId, false)
  const viewport = browserPageViewports.get(browserPageId)
  if (viewport) {
    viewport.shell.style.display = 'none'
    viewport.shell.inert = true
    viewport.shell.setAttribute('aria-hidden', 'true')
    viewport.shell.style.pointerEvents = 'none'
    viewport.shell.style.opacity = '0'
  }
}

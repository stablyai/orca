import { notifyBrowserAgentPageRevealed } from '@/lib/browser/agent-activity/browser-agent-activity-state'
import { hideRetainedHostWhileGuestIsBlank } from './browser-client-page-retained-elements'
import { isWebviewDragPassthroughActive } from '@/lib/browser/guest/webview-drag-passthrough'
import {
  browserGuestActivity,
  registerBrowserGuestActivity,
  reportBrowserGuestVisibility,
  setBrowserGuestVisible,
  unregisterBrowserGuestActivity
} from '@/lib/browser/guest/browser-guest-activity'
import {
  browserPageNeedsPaintRetention,
  onBrowserGuestPaintRetentionChange
} from '../retention/browser-page-paint-retention-terms'
import type { BrowserClientRetainedRendererPage } from './browser-client-page-retained-state'

function isBrowserClientPageContainerSized(
  container: HTMLElement | undefined
): DOMRect | undefined {
  const bounds = container?.getBoundingClientRect()
  return bounds && bounds.width > 0 && bounds.height > 0 ? bounds : undefined
}

export function syncBrowserClientPagePaintRetention(page: BrowserClientRetainedRendererPage): void {
  const container = page.visibleAttachment?.container
  const bounds = isBrowserClientPageContainerSized(container)
  const visible = Boolean(bounds)
  const shown = Boolean(container && isBrowserClientPageContainerShown(container, bounds))
  // An agent's capture or input, a phone or a paired viewer needs frames, as for a local page.
  const retained = browserPageNeedsPaintRetention(page.identity.browserPageId)
  const blank = page.host.dataset.browserClientPageBlank === 'true'
  const viewport = page.host.ownerDocument.defaultView
  const interactive = shown && !blank
  if (browserGuestActivity.get(page.identity.browserPageId)?.webview === page.webview) {
    setBrowserGuestVisible(page.identity.browserPageId, shown)
  }
  // Hide normal inactive attached pages (including unleased pages inside an opacity:0 sibling-retained tab) with display:none.
  const hiddenFromLayout = page.status === 'attached' && !shown && !retained && !blank
  // A preset can outsize the pane; the body-level host must not paint or take input past the scroller's client box, which leaves its scrollbars uncovered.
  const scroller = visible ? container!.closest('[data-browser-page-scroller]') : null
  const clipInsets = scroller
    ? scrollerClipInsets(bounds!, scroller.getBoundingClientRect(), scroller)
    : []
  const [bottomRight, bottomLeft] = visible
    ? framedCardBottomRadii(container!, bounds!)
    : ['0', '0']
  const rounded = bottomRight !== '0' || bottomLeft !== '0'
  // Chromium needs a sized, onscreen guest to composite even when its desktop pane is hidden.
  const style: Record<string, string> = hiddenFromLayout
    ? {
        display: 'none',
        opacity: '',
        visibility: '',
        'pointer-events': 'none',
        'clip-path': '',
        'border-bottom-right-radius': '',
        'border-bottom-left-radius': ''
      }
    : {
        display: 'flex',
        left: visible ? `${bounds!.left}px` : retained ? '0px' : '-10000px',
        top: visible ? `${bounds!.top}px` : '0px',
        width: visible
          ? `${bounds!.width}px`
          : retained
            ? `${Math.max(320, viewport?.innerWidth ?? 0)}px`
            : '1px',
        height: visible
          ? `${bounds!.height}px`
          : retained
            ? `${Math.max(240, viewport?.innerHeight ?? 0)}px`
            : '1px',
        opacity: interactive ? '' : retained || visible ? '0' : '',
        visibility: blank && !retained ? 'hidden' : '',
        'pointer-events': interactive && !isWebviewDragPassthroughActive() ? 'auto' : 'none',
        'clip-path': clipInsets.some((inset) => inset > 0)
          ? `inset(${clipInsets.map((inset) => `${inset}px`).join(' ')}${
              rounded ? ` round 0 0 ${bottomRight} ${bottomLeft}` : ''
            })`
          : '',
        // The body-level host escapes the framed card's clip, so it rounds the corners it shares with the card.
        'border-bottom-right-radius': rounded ? bottomRight : '',
        'border-bottom-left-radius': rounded ? bottomLeft : ''
      }
  applyHostStyle(page.host, style)
  const revealed = setHostInteractive(page.host, interactive)
  if (revealed) {
    // Attachment assigns the webview ref just after the initial paint sync returns.
    queueMicrotask(() => notifyBrowserAgentPageRevealed(page.identity.browserPageId))
  }
}

function applyHostStyle(host: HTMLElement, style: Record<string, string>): void {
  for (const [property, value] of Object.entries(style)) {
    if (host.style.getPropertyValue(property) !== value) {
      host.style.setProperty(property, value)
    }
  }
}

/** Returns whether this made an inert page interactive. */
function setHostInteractive(host: HTMLElement, interactive: boolean): boolean {
  const revealed = interactive && host.inert
  if (host.inert !== !interactive) {
    host.inert = !interactive
  }
  if (interactive) {
    if (host.hasAttribute('aria-hidden')) {
      host.removeAttribute('aria-hidden')
    }
  } else if (host.getAttribute('aria-hidden') !== 'true') {
    host.setAttribute('aria-hidden', 'true')
  }
  return revealed
}

function innerCornerRadius(radius: string, borderWidth: string): string {
  const parsedRadius = Number.parseFloat(radius)
  const parsedBorder = Number.parseFloat(borderWidth)
  if (!Number.isFinite(parsedRadius) || parsedRadius <= 0) {
    return '0'
  }
  return `${Math.max(0, parsedRadius - (Number.isFinite(parsedBorder) ? parsedBorder : 0))}px`
}

/** Bottom [right, left] radii of the enclosing card where the page reaches that corner, else '0'. */
function framedCardBottomRadii(container: HTMLElement, bounds: DOMRect): [string, string] {
  const overlay = container.closest<HTMLElement>('[data-pane-card]')
  if (!overlay) {
    return ['0', '0']
  }
  const style = getComputedStyle(overlay)
  const borderBottom = Number.parseFloat(style.borderBottomWidth) || 0
  const borderLeft = Number.parseFloat(style.borderLeftWidth) || 0
  const borderRight = Number.parseFloat(style.borderRightWidth) || 0
  const card = overlay.getBoundingClientRect()
  if (bounds.bottom < card.bottom - borderBottom - 1) {
    return ['0', '0']
  }
  return [
    bounds.right >= card.right - borderRight - 1
      ? innerCornerRadius(style.borderBottomRightRadius, style.borderBottomWidth)
      : '0',
    bounds.left <= card.left + borderLeft + 1
      ? innerCornerRadius(style.borderBottomLeftRadius, style.borderBottomWidth)
      : '0'
  ]
}

/** The pane shows its page: sized, and not hidden by an ancestor's opacity or visibility. */
export function isBrowserClientPageContainerShown(
  container: HTMLElement,
  bounds = container.getBoundingClientRect()
): boolean {
  // The host lives in <body>, so ancestor opacity hiding a retained inactive pane never reaches it.
  return (
    bounds.width > 0 &&
    bounds.height > 0 &&
    container.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  )
}

/** Runs `onShown` once the pane shows, using event-driven observers with zero periodic timers. */
export function whenBrowserClientPageContainerShown(
  container: HTMLElement,
  onShown: () => void
): () => void {
  if (isBrowserClientPageContainerShown(container)) {
    return (onShown(), () => {})
  }
  let stopped = false
  const observers: { disconnect(): void }[] = []
  const stop = (): void => {
    if (!stopped) {
      stopped = true
      observers.forEach((o) => o.disconnect())
      document.removeEventListener('visibilitychange', check)
    }
  }
  const check = (): void => {
    if (!stopped && isBrowserClientPageContainerShown(container)) {
      stop()
      onShown()
    }
  }
  if (typeof Node === 'undefined' || container instanceof Node) {
    const ro = typeof ResizeObserver === 'undefined' ? null : ResizeObserver
    const io = typeof IntersectionObserver === 'undefined' ? null : IntersectionObserver
    for (const Obs of [ro, io]) {
      if (Obs) {
        const obs = new Obs(check)
        void (obs.observe(container), observers.push(obs))
      }
    }
    if (typeof MutationObserver !== 'undefined') {
      const mo = new MutationObserver(check)
      const opts = { attributes: true, attributeFilter: ['style', 'class', 'hidden', 'data-state'] }
      for (let el: Element | null = container; el; el = el.parentElement) {
        mo.observe(el, opts)
      }
      observers.push(mo)
    }
  }
  document.addEventListener('visibilitychange', check)
  return stop
}

function scrollerClipInsets(bounds: DOMRect, scrollerBounds: DOMRect, scroller: Element): number[] {
  const left = scrollerBounds.left + scroller.clientLeft
  const top = scrollerBounds.top + scroller.clientTop
  return [
    top - bounds.top,
    bounds.right - (left + scroller.clientWidth),
    bounds.bottom - (top + scroller.clientHeight),
    left - bounds.left
  ].map((inset) => Math.max(0, inset))
}

/** Memory Saver frees a hidden This-device page the way it frees a hidden local tab. */
export function trackBrowserClientPageGuestActivity(page: BrowserClientRetainedRendererPage): void {
  registerBrowserGuestActivity(page.identity.browserPageId, page.webview)
  syncBrowserClientPagePaintRetention(page)
}

/** A profile switch's two guests share a page id: the survivor of a retired one reports again. */
export function forgetBrowserClientPageGuestActivity(
  page: BrowserClientRetainedRendererPage,
  pages: Iterable<BrowserClientRetainedRendererPage>
): void {
  if (browserGuestActivity.get(page.identity.browserPageId)?.webview !== page.webview) {
    return
  }
  unregisterBrowserGuestActivity(page.identity.browserPageId)
  let survivor: BrowserClientRetainedRendererPage | null = null
  for (const candidate of pages) {
    if (
      candidate !== page &&
      candidate.status === 'attached' &&
      candidate.identity.browserPageId === page.identity.browserPageId &&
      (!survivor || candidate.identity.pageHostGeneration > survivor.identity.pageHostGeneration)
    ) {
      survivor = candidate
    }
  }
  if (survivor) {
    trackBrowserClientPageGuestActivity(survivor)
  }
}

export function retainBrowserClientPagePaint(page: BrowserClientRetainedRendererPage): () => void {
  syncBrowserClientPagePaintRetention(page)
  return onBrowserGuestPaintRetentionChange((browserPageId) => {
    if (browserPageId === page.identity.browserPageId) {
      syncBrowserClientPagePaintRetention(page)
    }
  })
}

export function createBrowserClientPageLoadCommitHandler(page: BrowserClientRetainedRendererPage) {
  const onLoadCommit = hideRetainedHostWhileGuestIsBlank(page.host)
  return (event: Electron.LoadCommitEvent): void => {
    onLoadCommit(event)
    syncBrowserClientPagePaintRetention(page)
    // Main binds the guest after mount and before its first navigation; report again once it can hear.
    if (
      event.isMainFrame &&
      browserGuestActivity.get(page.identity.browserPageId)?.webview === page.webview
    ) {
      reportBrowserGuestVisibility(page.identity.browserPageId)
    }
  }
}

import type { WebFrame } from 'electron'
import { browserColorProbe } from '../../../shared/color/browser-color-probe'
import { luminance, over } from '../../../shared/color/rgba-contrast'

const DARK_APPEARANCE = '(prefers-color-scheme: dark) and (forced-colors: none)'
const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml'
const COLOR_SCHEME_META = 'meta[name="color-scheme" i]'
const PAGE_STYLE_SOURCE = `style, link[rel~="stylesheet" i], ${COLOR_SCHEME_META}`

// Use scrollbar-sleek colors at user origin so page-authored scrollbar declarations win.
const DARK_VIEWPORT_SCROLLBAR_CSS = `@media ${DARK_APPEARANCE} {
  html::-webkit-scrollbar {
    width: 12px;
    height: 12px;
    background: transparent;
  }
  html::-webkit-scrollbar-thumb {
    background: rgb(172 172 172 / 34%);
    border: 3px solid transparent;
    background-clip: content-box;
    border-radius: 12px;
  }
  html::-webkit-scrollbar-corner { background: transparent }
}`

function hasDarkCanvas(rootBackground: string, bodyBackground: string): boolean {
  const rootColor = browserColorProbe(rootBackground)
  const bodyColor = browserColorProbe(bodyBackground)
  if (!rootColor || !bodyColor) {
    return false
  }
  // A transparent HTML background lets the body paint the viewport canvas.
  const canvas = rootColor[3] === 0 ? bodyColor : rootColor
  return canvas[3] === 1 && luminance(canvas) < 0.12 && luminance(over(bodyColor, canvas)) < 0.12
}

function createClassicScrollbarProbe(): (root: HTMLHtmlElement) => boolean | undefined {
  const host = document.createElementNS(HTML_NAMESPACE, 'span')
  host.style.cssText =
    'all: initial !important; position: fixed !important; inset: 0 auto auto 0 !important; visibility: hidden !important; contain: strict !important; pointer-events: none !important'
  host.setAttribute('aria-hidden', 'true')
  const probe = document.createElementNS(HTML_NAMESPACE, 'div')
  probe.style.cssText = 'width: 64px; height: 64px; overflow: scroll; scrollbar-color: auto'
  const overflow = document.createElementNS(HTML_NAMESPACE, 'div')
  overflow.style.height = '128px'
  probe.append(overflow)
  // Keep page-authored scrollbar rules out of the system scrollbar measurement.
  host.attachShadow({ mode: 'closed' }).append(probe)
  return (root) => {
    if (!innerWidth || !innerHeight) {
      return undefined
    }
    root.append(host)
    try {
      const width = probe.offsetWidth
      return width && probe.offsetHeight ? width > probe.clientWidth : undefined
    } finally {
      host.remove()
    }
  }
}

function isPageStyleSource(node: Node): boolean {
  return node instanceof Element && node.matches(PAGE_STYLE_SOURCE)
}

function affectsPageStyle({
  type,
  target,
  addedNodes,
  removedNodes,
  attributeName
}: MutationRecord): boolean {
  if (type === 'attributes') {
    return (
      isPageStyleSource(target) ||
      (target instanceof HTMLLinkElement && attributeName === 'rel') ||
      (target instanceof HTMLMetaElement && attributeName === 'name')
    )
  }
  // Child-list records other than root replacements came from html or the head subtree.
  if (target === document) {
    return false
  }
  const containsStyleSource = (node: Node): boolean =>
    isPageStyleSource(node) ||
    (node instanceof Element && node.querySelector(PAGE_STYLE_SOURCE) !== null)
  return (
    target instanceof HTMLStyleElement ||
    target.parentElement instanceof HTMLStyleElement ||
    Array.from(addedNodes).some(containsStyleSource) ||
    Array.from(removedNodes).some(containsStyleSource)
  )
}

export function installBrowserGuestDarkScrollbar(
  frame: Pick<WebFrame, 'insertCSS' | 'removeInsertedCSS'>,
  subscribeNativeTheme: (listener: () => void) => void
): void {
  const darkAppearance = matchMedia(DARK_APPEARANCE)
  let canvas: { root: string; body: string; dark: boolean } | undefined
  let scrollbarProbe: ReturnType<typeof createClassicScrollbarProbe> | undefined
  // A page restyle can change eligibility, but it cannot change the native scrollbar mode.
  let classicScrollbars: boolean | undefined
  let key: string | undefined
  const shouldApply = (): boolean => {
    const { documentElement: root, body } = document
    if (
      !darkAppearance.matches ||
      !(root instanceof HTMLHtmlElement) ||
      !body ||
      document.head?.querySelector(COLOR_SCHEME_META)
    ) {
      return false
    }
    const rootStyle = getComputedStyle(root)
    const bodyStyle = getComputedStyle(body)
    if (
      rootStyle.colorScheme !== 'normal' ||
      rootStyle.backgroundImage !== 'none' ||
      bodyStyle.backgroundImage !== 'none'
    ) {
      return false
    }
    const rootBackground = rootStyle.backgroundColor
    const bodyBackground = bodyStyle.backgroundColor
    if (canvas?.root !== rootBackground || canvas.body !== bodyBackground) {
      canvas = {
        root: rootBackground,
        body: bodyBackground,
        dark: hasDarkCanvas(rootBackground, bodyBackground)
      }
    }
    return (
      canvas.dark &&
      (classicScrollbars ??= (scrollbarProbe ??= createClassicScrollbarProbe())(root)) === true
    )
  }

  let scheduled = false
  const scheduleUpdate = (): void => {
    if (scheduled || (!darkAppearance.matches && key === undefined)) {
      return
    }
    scheduled = true
    requestAnimationFrame(() => {
      scheduled = false
      if (shouldApply()) {
        key ??= frame.insertCSS(DARK_VIEWPORT_SCROLLBAR_CSS, { cssOrigin: 'user' })
      } else if (key !== undefined) {
        frame.removeInsertedCSS(key)
        key = undefined
      }
    })
  }

  const observePage = (): (() => void) => {
    let root: Element | null = document.documentElement
    let body = document.body
    let head = document.head
    const observer = new MutationObserver((mutations) => {
      if (root !== document.documentElement || body !== document.body || head !== document.head) {
        root = document.documentElement
        body = document.body
        head = document.head
        observeCanvas()
        scheduleUpdate()
      } else if (
        mutations.some(
          (record) =>
            (record.type === 'attributes' && (record.target === root || record.target === body)) ||
            affectsPageStyle(record)
        )
      ) {
        scheduleUpdate()
      }
    })
    const observeCanvas = (): void => {
      observer.disconnect()
      observer.observe(document, { childList: true })
      if (!(root instanceof HTMLHtmlElement)) {
        return
      }
      observer.observe(root, { attributes: true, childList: true })
      if (body) {
        observer.observe(body, { attributes: true })
      }
      if (head) {
        observer.observe(head, {
          attributes: true,
          attributeFilter: ['href', 'media', 'disabled', 'rel', 'name', 'content'],
          childList: true,
          characterData: true,
          subtree: true
        })
      }
    }
    observeCanvas()
    return () => observer.disconnect()
  }

  let disconnectPageObserver: (() => void) | undefined
  const updateAppearance = (): void => {
    if (document.readyState === 'loading') {
      return
    }
    if (darkAppearance.matches) {
      disconnectPageObserver ??= observePage()
    } else {
      disconnectPageObserver?.()
      disconnectPageObserver = undefined
    }
    scheduleUpdate()
  }

  darkAppearance.addEventListener('change', updateAppearance)
  // A native mode change can leave the custom viewport gutter, and therefore its size, unchanged.
  const onNativeScrollbarChange = (): void => {
    classicScrollbars = undefined
    scheduleUpdate()
  }
  subscribeNativeTheme(onNativeScrollbarChange)
  window.addEventListener('resize', onNativeScrollbarChange)
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', updateAppearance, { once: true })
  } else {
    updateAppearance()
  }
  const onCanvasSettled = ({ target }: Event): void => {
    if (
      target === document.documentElement ||
      target === document.body ||
      (target instanceof Node && isPageStyleSource(target))
    ) {
      scheduleUpdate()
    }
  }
  for (const type of [
    'transitionend',
    'transitioncancel',
    'animationend',
    'animationcancel',
    'load'
  ]) {
    document.addEventListener(type, onCanvasSettled, true)
  }
}

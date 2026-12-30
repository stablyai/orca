import { isSupportedLanguage } from '@pierre/highlights/core'
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { subscribeChromiumAccessibility } from './chromium-accessibility-state'
import {
  extractLanguageFromClassList,
  highlightMarkdownCodeIndex,
  normalizeMarkdownHighlightLanguage,
  supportsMarkdownCodeCssHighlights
} from './markdown-code-highlight'
import {
  CODE_VIEWPORT_OVERSCAN_PX,
  clearOwnerCodeHighlightRanges,
  resolveVisibleCodeBlockWindow,
  setOwnerCodeHighlightRanges,
  type CachedCodeBlockWindow
} from './markdown-code-highlight-ranges'
import {
  ensurePierreHighlightsLoaded,
  isPierreHighlightsReady,
  subscribePierreHighlightsReady
} from '@/lib/syntax-highlighting/pierre-highlights-loader'
import { subscribePluginCodeBlockSyntaxChanges } from '@/lib/syntax-highlighting/plugin-code-block-syntax'
import { ensurePluginSyntaxesLoaded } from '@/store/plugins/syntax/plugin-syntax-packs'

export type HighlightableCodeBlockTarget = {
  readonly element: HTMLElement
  readonly language: string | null | undefined
  readonly readCode: () => string
}

export type MarkdownCodeCssHighlightController = {
  /** Recompute visible ranges immediately (e.g. after mount, content update, or ProseMirror edit). */
  syncNow: (force?: boolean) => void
  /** Coalesce a sync into the next animation frame (e.g. on scroll or resize). */
  scheduleSync: (force?: boolean) => void
  /** Attach passive scroll/resize listeners on the current scroll root and observed surface. */
  attachViewportListeners: () => void
  destroy: () => void
}

export function findScrollContainer(element: HTMLElement | null): HTMLElement | null {
  let current = element?.parentElement ?? null
  while (current) {
    const style = window.getComputedStyle(current)
    if (
      style.overflowY === 'auto' ||
      style.overflowY === 'scroll' ||
      style.overflowY === 'overlay'
    ) {
      return current
    }
    current = current.parentElement
  }
  return null
}

function getViewportVerticalBounds(scrollRoot: HTMLElement | null): {
  top: number
  bottom: number
} {
  const winHeight = window.innerHeight || 900
  if (!scrollRoot || !scrollRoot.isConnected) {
    return { top: 0, bottom: winHeight }
  }
  const rect = scrollRoot.getBoundingClientRect()
  if (rect.height <= 0) {
    return { top: 0, bottom: winHeight }
  }
  return {
    top: Math.max(0, rect.top),
    bottom: Math.min(winHeight, rect.bottom)
  }
}

function setsEqual(a: Set<HTMLElement>, b: Set<HTMLElement>): boolean {
  if (a.size !== b.size) {
    return false
  }
  for (const el of a) {
    if (!b.has(el)) {
      return false
    }
  }
  return true
}

function mergeWindowRanges(windows: readonly CachedCodeBlockWindow[]): Map<number, StaticRange[]> {
  const merged = new Map<number, StaticRange[]>()
  for (let i = 0; i < windows.length; i += 1) {
    for (const [styleId, ranges] of windows[i]!.ranges) {
      let dest = merged.get(styleId)
      if (!dest) {
        dest = []
        merged.set(styleId, dest)
      }
      for (let j = 0; j < ranges.length; j += 1) {
        dest.push(ranges[j]!)
      }
    }
  }
  return merged
}

function collectVisibleBlockWindows({
  blocks,
  scrollRoot,
  blockCache,
  force
}: {
  blocks: readonly HighlightableCodeBlockTarget[]
  scrollRoot: HTMLElement | null
  blockCache: WeakMap<HTMLElement, CachedCodeBlockWindow>
  force: boolean
}): {
  activeElements: Set<HTMLElement>
  activeWindows: CachedCodeBlockWindow[]
  changed: boolean
  needsWasm: boolean
} {
  const { top: viewTop, bottom: viewBottom } = getViewportVerticalBounds(scrollRoot)
  const activeElements = new Set<HTMLElement>()
  const activeWindows: CachedCodeBlockWindow[] = []
  let changed = force
  let needsWasm = false

  for (let i = 0; i < blocks.length; i += 1) {
    const target = blocks[i]!
    const lang = normalizeMarkdownHighlightLanguage(target.language)
    if (!lang || !target.element.isConnected) {
      continue
    }
    const rect = target.element.getBoundingClientRect()
    if (
      rect.height <= 0 ||
      rect.bottom < viewTop - CODE_VIEWPORT_OVERSCAN_PX ||
      rect.top > viewBottom + CODE_VIEWPORT_OVERSCAN_PX
    ) {
      continue
    }
    const code = target.readCode()
    if (!code) {
      continue
    }
    if (isSupportedLanguage(lang) && !isPierreHighlightsReady()) {
      needsWasm = true
      continue
    }
    activeElements.add(target.element)
    const cached = blockCache.get(target.element)
    const sameSource =
      !force && cached !== undefined && cached.language === lang && cached.code === code

    // Reuse the cached index without re-tokenizing or re-hashing into the global LRU map.
    const index = sameSource ? cached.index : highlightMarkdownCodeIndex(lang, code)
    if (!index) {
      continue
    }
    const { entry, reused } = resolveVisibleCodeBlockWindow({
      element: target.element,
      language: lang,
      code,
      index,
      rect,
      viewTop,
      viewBottom,
      cached,
      sameSource: sameSource && !force
    })
    if (!reused) {
      blockCache.set(target.element, entry)
      changed = true
    }
    activeWindows.push(entry)
  }

  return { activeElements, activeWindows, changed, needsWasm }
}

export function createMarkdownCodeCssHighlightController({
  getBlocks,
  getScrollRoot,
  getObservedElement
}: {
  getBlocks: () => readonly HighlightableCodeBlockTarget[]
  getScrollRoot: () => HTMLElement | null
  getObservedElement?: () => HTMLElement | null
}): MarkdownCodeCssHighlightController {
  const owner = Symbol('markdown-code-css-highlights')
  const blockCache = new WeakMap<HTMLElement, CachedCodeBlockWindow>()
  let lastActiveElements = new Set<HTMLElement>()
  let rafId: number | null = null
  let pendingForce = false
  let destroyed = false
  let attachedScrollRoot: HTMLElement | null = null
  let attachedObservedEl: HTMLElement | null = null
  let resizeObserver: ResizeObserver | null = null
  let intersectionObserver: IntersectionObserver | null = null
  const observedBlockEls = new Set<HTMLElement>()
  let wasmUnsubscribe: (() => void) | null = null
  let pluginSyntaxUnsubscribe: (() => void) | null = null

  const onViewportChange = (): void => {
    scheduleSync(false)
  }

  const detachViewportListeners = (): void => {
    if (attachedScrollRoot) {
      attachedScrollRoot.removeEventListener('scroll', onViewportChange)
      attachedScrollRoot = null
    }
    attachedObservedEl = null
    resizeObserver?.disconnect()
    resizeObserver = null
    intersectionObserver?.disconnect()
    intersectionObserver = null
    observedBlockEls.clear()
  }

  const syncObservedBlocks = (blocks: readonly HighlightableCodeBlockTarget[]): void => {
    if (!intersectionObserver) {
      return
    }
    const nextEls = new Set<HTMLElement>()
    for (let i = 0; i < blocks.length; i += 1) {
      const el = blocks[i]!.element
      if (el !== attachedObservedEl && el.isConnected) {
        nextEls.add(el)
        if (!observedBlockEls.has(el)) {
          observedBlockEls.add(el)
          intersectionObserver.observe(el)
        }
      }
    }
    for (const el of observedBlockEls) {
      if (!nextEls.has(el)) {
        observedBlockEls.delete(el)
        intersectionObserver.unobserve(el)
      }
    }
  }

  const attachViewportListeners = (): void => {
    if (destroyed || !supportsMarkdownCodeCssHighlights()) {
      return
    }
    const nextRoot = getScrollRoot()
    const nextObserved = getObservedElement?.() ?? null
    if (nextRoot === attachedScrollRoot && nextObserved === attachedObservedEl) {
      return
    }
    detachViewportListeners()
    attachedScrollRoot = nextRoot
    attachedObservedEl = nextObserved
    nextRoot?.addEventListener('scroll', onViewportChange, { passive: true })
    if (typeof ResizeObserver === 'function' && (nextRoot || nextObserved)) {
      resizeObserver = new ResizeObserver(onViewportChange)
      if (nextRoot) {
        resizeObserver.observe(nextRoot)
      }
      if (nextObserved && nextObserved !== nextRoot) {
        resizeObserver.observe(nextObserved)
      }
    }
    // Catch bodies or interior code blocks entering view without scroll (e.g. sibling collapse).
    if (typeof IntersectionObserver === 'function') {
      intersectionObserver = new IntersectionObserver(onViewportChange, {
        root: nextRoot,
        rootMargin: `${CODE_VIEWPORT_OVERSCAN_PX}px 0px`
      })
      if (nextObserved) {
        intersectionObserver.observe(nextObserved)
      }
    }
  }

  const syncNow = (force = false): void => {
    if (destroyed || !supportsMarkdownCodeCssHighlights()) {
      return
    }
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId)
      rafId = null
      pendingForce = false
    }
    attachViewportListeners()
    const blocks = getBlocks()
    syncObservedBlocks(blocks)
    if (blocks.length === 0) {
      if (lastActiveElements.size > 0) {
        lastActiveElements = new Set()
        clearOwnerCodeHighlightRanges(owner)
      }
      return
    }
    ensurePluginSyntaxesLoaded()
    pluginSyntaxUnsubscribe ??= subscribePluginCodeBlockSyntaxChanges(() => {
      syncNow(true)
    })

    const { activeElements, activeWindows, changed, needsWasm } = collectVisibleBlockWindows({
      blocks,
      scrollRoot: attachedScrollRoot,
      blockCache,
      force
    })

    if (needsWasm) {
      wasmUnsubscribe ??= subscribePierreHighlightsReady(() => {
        wasmUnsubscribe = null
        syncNow(true)
      })
      void ensurePierreHighlightsLoaded().catch(() => {})
    }

    if (!changed && setsEqual(activeElements, lastActiveElements)) {
      return
    }
    lastActiveElements = activeElements
    setOwnerCodeHighlightRanges(owner, mergeWindowRanges(activeWindows))
  }

  const scheduleSync = (force = false): void => {
    if (destroyed || !supportsMarkdownCodeCssHighlights()) {
      return
    }
    pendingForce ||= force
    if (rafId !== null) {
      return
    }
    rafId = window.requestAnimationFrame(() => {
      rafId = null
      const shouldForce = pendingForce
      pendingForce = false
      syncNow(shouldForce)
    })
  }

  const destroy = (): void => {
    destroyed = true
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId)
      rafId = null
    }
    detachViewportListeners()
    wasmUnsubscribe?.()
    wasmUnsubscribe = null
    pluginSyntaxUnsubscribe?.()
    pluginSyntaxUnsubscribe = null
    lastActiveElements = new Set()
    clearOwnerCodeHighlightRanges(owner)
  }

  return { syncNow, scheduleSync, attachViewportListeners, destroy }
}

function readCodeElementText(codeEl: HTMLElement): string {
  if (codeEl.childNodes.length === 1 && codeEl.firstChild instanceof Text) {
    return codeEl.firstChild.data
  }
  return codeEl.textContent ?? ''
}

function collectDomCodeBlocks(container: HTMLElement): HighlightableCodeBlockTarget[] {
  const targets: HighlightableCodeBlockTarget[] = []
  const nodes = container.querySelectorAll<HTMLElement>('pre > code')
  for (let i = 0; i < nodes.length; i += 1) {
    const codeEl = nodes[i]!
    const language = extractLanguageFromClassList(codeEl.className)
    if (!language) {
      continue
    }
    targets.push({ element: codeEl, language, readCode: () => readCodeElementText(codeEl) })
  }
  return targets
}

function nodeMayAffectCodeBlock(node: Node): boolean {
  if (!(node instanceof Element)) {
    return false
  }
  if (node.tagName === 'PRE') {
    return true
  }
  if (node.firstElementChild === null) {
    return false
  }
  return node.querySelector('pre > code') !== null
}

function mutationsAffectCodeBlocks(records: readonly MutationRecord[]): boolean {
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i]!
    if (record.target instanceof Element && record.target.closest('pre') !== null) {
      return true
    }
    for (let j = 0; j < record.addedNodes.length; j += 1) {
      if (nodeMayAffectCodeBlock(record.addedNodes[j]!)) {
        return true
      }
    }
    for (let j = 0; j < record.removedNodes.length; j += 1) {
      if (nodeMayAffectCodeBlock(record.removedNodes[j]!)) {
        return true
      }
    }
  }
  return false
}

export function useSupportsMarkdownCodeCssHighlights(): boolean {
  return useSyncExternalStore(
    subscribeChromiumAccessibility,
    supportsMarkdownCodeCssHighlights,
    supportsMarkdownCodeCssHighlights
  )
}

/** Paint viewport-windowed CSS.highlights on all `<pre><code>` blocks inside a Markdown preview container. */
export function useMarkdownCodeCssHighlights(
  containerElement: HTMLElement | null,
  scrollRootElement: HTMLElement | null,
  contentSignature: unknown
): void {
  const controllerRef = useRef<MarkdownCodeCssHighlightController | null>(null)
  const supported = useSupportsMarkdownCodeCssHighlights()

  useLayoutEffect(() => {
    if (!containerElement || !supported) {
      return
    }
    const controller = createMarkdownCodeCssHighlightController({
      getBlocks: () => collectDomCodeBlocks(containerElement),
      getScrollRoot: () => scrollRootElement ?? findScrollContainer(containerElement),
      getObservedElement: () => containerElement
    })
    controllerRef.current = controller
    const mutationObserver =
      typeof MutationObserver === 'function'
        ? new MutationObserver((records) => {
            if (mutationsAffectCodeBlocks(records)) {
              controller.scheduleSync(false)
            }
          })
        : null
    mutationObserver?.observe(containerElement, { childList: true, subtree: true })
    return () => {
      mutationObserver?.disconnect()
      controller.destroy()
      if (controllerRef.current === controller) {
        controllerRef.current = null
      }
    }
  }, [containerElement, scrollRootElement, supported])

  useLayoutEffect(() => {
    controllerRef.current?.syncNow(false)
  }, [containerElement, scrollRootElement, contentSignature, supported])
}

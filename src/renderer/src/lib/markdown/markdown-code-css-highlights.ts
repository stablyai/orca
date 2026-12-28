import { useLayoutEffect } from 'react'
import {
  extractLanguageFromClassList,
  highlightMarkdownCodeIndex,
  normalizeMarkdownHighlightLanguage,
  supportsMarkdownCodeCssHighlights
} from './markdown-code-highlight'
import {
  appendCodeBlockRanges,
  clearOwnerCodeHighlightRanges,
  setOwnerCodeHighlightRanges
} from './markdown-code-highlight-ranges'
import {
  ensurePierreHighlightsLoaded,
  isPierreHighlightsReady,
  subscribePierreHighlightsReady
} from '../syntax-highlighting/pierre-highlights-loader'

function readCodeElementText(codeEl: HTMLElement): string {
  if (codeEl.childNodes.length === 1 && codeEl.firstChild instanceof Text) {
    return codeEl.firstChild.data
  }
  return codeEl.textContent ?? ''
}

/** Paint CSS.highlights on all `<pre><code>` blocks inside a Markdown preview container. */
export function useMarkdownCodeCssHighlights(
  containerElement: HTMLElement | null,
  _scrollRootElement: HTMLElement | null,
  contentSignature: unknown
): void {
  useLayoutEffect(() => {
    if (!containerElement || !supportsMarkdownCodeCssHighlights()) {
      return
    }
    const owner = Symbol('markdown-code-css-highlights')
    let destroyed = false
    let rafId: number | null = null
    let wasmUnsubscribe: (() => void) | null = null

    const sync = (): void => {
      if (destroyed) {
        return
      }
      const nodes = containerElement.querySelectorAll<HTMLElement>('pre > code')
      const merged = new Map<number, StaticRange[]>()
      let needsWasm = false

      for (let i = 0; i < nodes.length; i += 1) {
        const codeEl = nodes[i]!
        const lang = normalizeMarkdownHighlightLanguage(
          extractLanguageFromClassList(codeEl.className)
        )
        if (!lang || !codeEl.isConnected) {
          continue
        }
        const code = readCodeElementText(codeEl)
        if (!code) {
          continue
        }
        if (!isPierreHighlightsReady()) {
          needsWasm = true
          continue
        }
        const index = highlightMarkdownCodeIndex(lang, code)
        if (index) {
          appendCodeBlockRanges(codeEl, index, merged)
        }
      }

      if (needsWasm) {
        if (wasmUnsubscribe === null) {
          wasmUnsubscribe = subscribePierreHighlightsReady(() => {
            wasmUnsubscribe = null
            sync()
          })
        }
        void ensurePierreHighlightsLoaded().catch(() => {})
      }
      setOwnerCodeHighlightRanges(owner, merged)
    }

    sync()
    const mutationObserver =
      typeof MutationObserver === 'function'
        ? new MutationObserver(() => {
            if (rafId !== null) {
              return
            }
            rafId = window.requestAnimationFrame(() => {
              rafId = null
              sync()
            })
          })
        : null
    mutationObserver?.observe(containerElement, { childList: true, subtree: true })

    return () => {
      destroyed = true
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId)
      }
      mutationObserver?.disconnect()
      wasmUnsubscribe?.()
      clearOwnerCodeHighlightRanges(owner)
    }
  }, [containerElement, contentSignature])
}

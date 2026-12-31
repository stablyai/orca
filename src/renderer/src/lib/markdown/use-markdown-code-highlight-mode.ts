import { useSyncExternalStore } from 'react'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import {
  isPierreHighlightsReady,
  subscribePierreHighlightsReady
} from '@/lib/syntax-highlighting/pierre-highlights-loader'
import { useSupportsMarkdownCodeCssHighlights } from './markdown-code-css-highlights'

/** 'css' paints over plain code text; the other modes render spans, which need a reparse once the WASM is ready. */
export type MarkdownCodeHighlightMode = 'css' | 'pending' | 'ready'

const ALWAYS_READY = (): boolean => true
// Conservative pre-scan: matches fenced blocks with an info string or raw HTML <pre>.
const MAY_HAVE_HIGHLIGHTABLE_CODE = /(?:`{3}|~{3})[ \t]*[^\s`~]|<pre\b/i

/** Changes whenever the rendered code DOM of `content` has to be replaced. */
export function useMarkdownCodeHighlightMode(content: string): MarkdownCodeHighlightMode {
  const useCssHighlights = useSupportsMarkdownCodeCssHighlights()
  const waitForHighlights =
    !useCssHighlights && !isPierreHighlightsReady() && MAY_HAVE_HIGHLIGHTABLE_CODE.test(content)
  const highlightsReady = useSyncExternalStore(
    waitForHighlights ? subscribePierreHighlightsReady : subscribeToNothing,
    waitForHighlights ? isPierreHighlightsReady : ALWAYS_READY,
    waitForHighlights ? isPierreHighlightsReady : ALWAYS_READY
  )
  if (useCssHighlights) {
    return 'css'
  }
  return highlightsReady ? 'ready' : 'pending'
}

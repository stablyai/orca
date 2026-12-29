import { memo, useSyncExternalStore } from 'react'
import 'katex/dist/katex.min.css'
import '@/assets/markdown-preview.css'
import Markdown, { type Components } from 'react-markdown'
import { MARKDOWN_REMARK_PLUGINS, MARKDOWN_REHYPE_PLUGINS } from './markdown-preview-plugins'
import { markdownPreviewUrlTransform } from '../links/markdown-preview-url-transform'
import {
  isPierreHighlightsReady,
  subscribePierreHighlightsReady
} from '@/lib/syntax-highlighting/pierre-highlights-loader'
import {
  subscribeMarkdownCodeCssHighlightsSupport,
  supportsMarkdownCodeCssHighlights
} from '@/lib/markdown/markdown-code-highlight'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

// Why: React Compiler memoizes <Markdown> on props; swapping plugin ref invalidates it on ready or fallback switch.
const READY_MARKDOWN_REHYPE_PLUGINS = [...MARKDOWN_REHYPE_PLUGINS]
const ALWAYS_READY = (): boolean => true
// Conservative pre-scan: matches fenced blocks with an info string or raw HTML <pre>.
const MAY_HAVE_HIGHLIGHTABLE_CODE = /(?:`{3}|~{3})[ \t]*[^\s`~]|<pre\b/i

// Why: find-state renders must not rebuild the full remark/rehype pipeline.
export const MarkdownPreviewBody = memo(function MarkdownPreviewBody({
  content,
  components
}: {
  content: string
  components: Components
}) {
  const useCssHighlights = useSyncExternalStore(
    subscribeMarkdownCodeCssHighlightsSupport,
    supportsMarkdownCodeCssHighlights,
    supportsMarkdownCodeCssHighlights
  )
  // With CSS.highlights, code blocks paint directly on their text node when WASM loads without reparsing Markdown.
  const waitForHighlights =
    !useCssHighlights && !isPierreHighlightsReady() && MAY_HAVE_HIGHLIGHTABLE_CODE.test(content)
  const highlightsReady = useSyncExternalStore(
    waitForHighlights ? subscribePierreHighlightsReady : subscribeToNothing,
    waitForHighlights ? isPierreHighlightsReady : ALWAYS_READY,
    waitForHighlights ? isPierreHighlightsReady : ALWAYS_READY
  )
  return (
    <Markdown
      components={components}
      urlTransform={markdownPreviewUrlTransform}
      remarkPlugins={MARKDOWN_REMARK_PLUGINS}
      rehypePlugins={
        !useCssHighlights && highlightsReady
          ? READY_MARKDOWN_REHYPE_PLUGINS
          : MARKDOWN_REHYPE_PLUGINS
      }
    >
      {content}
    </Markdown>
  )
})

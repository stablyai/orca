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

const READY_MARKDOWN_REHYPE_PLUGINS = [...MARKDOWN_REHYPE_PLUGINS]

// Why: find-state renders must not rebuild the full remark/rehype pipeline.
export const MarkdownPreviewBody = memo(function MarkdownPreviewBody({
  content,
  components
}: {
  content: string
  components: Components
}) {
  const highlightsReady = useSyncExternalStore(
    subscribePierreHighlightsReady,
    isPierreHighlightsReady,
    isPierreHighlightsReady
  )
  return (
    <Markdown
      components={components}
      urlTransform={markdownPreviewUrlTransform}
      remarkPlugins={MARKDOWN_REMARK_PLUGINS}
      rehypePlugins={highlightsReady ? READY_MARKDOWN_REHYPE_PLUGINS : MARKDOWN_REHYPE_PLUGINS}
    >
      {content}
    </Markdown>
  )
})

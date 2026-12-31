import { memo } from 'react'
import 'katex/dist/katex.min.css'
import '@/assets/markdown-preview.css'
import Markdown, { type Components } from 'react-markdown'
import { MARKDOWN_REMARK_PLUGINS, MARKDOWN_REHYPE_PLUGINS } from './markdown-preview-plugins'
import { markdownPreviewUrlTransform } from '../links/markdown-preview-url-transform'
import {
  useMarkdownCodeHighlightMode,
  type MarkdownCodeHighlightMode
} from '@/lib/markdown/use-markdown-code-highlight-mode'

// Why: React Compiler memoizes <Markdown> on props; one plugin ref per mode makes every mode change reparse.
const REHYPE_PLUGINS_BY_MODE: Record<MarkdownCodeHighlightMode, typeof MARKDOWN_REHYPE_PLUGINS> = {
  css: MARKDOWN_REHYPE_PLUGINS,
  pending: [...MARKDOWN_REHYPE_PLUGINS],
  ready: [...MARKDOWN_REHYPE_PLUGINS]
}

// Why: find-state renders must not rebuild the full remark/rehype pipeline.
export const MarkdownPreviewBody = memo(function MarkdownPreviewBody({
  content,
  components
}: {
  content: string
  components: Components
}) {
  const highlightMode = useMarkdownCodeHighlightMode(content)
  return (
    <Markdown
      components={components}
      urlTransform={markdownPreviewUrlTransform}
      remarkPlugins={MARKDOWN_REMARK_PLUGINS}
      rehypePlugins={REHYPE_PLUGINS_BY_MODE[highlightMode]}
    >
      {content}
    </Markdown>
  )
})

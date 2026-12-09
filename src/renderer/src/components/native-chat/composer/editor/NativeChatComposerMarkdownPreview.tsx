import type { Ref } from 'react'
import CommentMarkdown, {
  type CommentMarkdownExtension
} from '@/components/comment-markdown/CommentMarkdown'
import { useTranslate } from '@/i18n/use-translate'
import '../../markdown/native-chat-markdown.css'

// Drafts can contain private links. Preview them without navigation or automatic image requests.
const draftMarkdown: CommentMarkdownExtension = {
  remarkPlugins: [],
  sanitizeAttributes: {},
  components: {
    a: ({ children }) => <span className="underline">{children}</span>,
    img: ({ alt }) => <span>{alt}</span>
  }
}

export function NativeChatComposerMarkdownPreview({
  ref,
  source,
  onClose
}: {
  ref: Ref<HTMLDivElement>
  source: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <CommentMarkdown
      ref={ref}
      role="region"
      aria-label={t('components.native-chat.composer.previewMarkdown', 'Preview Markdown')}
      tabIndex={0}
      data-native-chat-typing-redirect-ignore="true"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}
      className="native-chat-markdown scrollbar-sleek w-full min-h-12 max-h-[calc(8lh+0.5rem)] overflow-auto rounded-md px-2 py-1 text-sm text-chat-foreground-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:min-h-14"
      variant="document"
      content={source}
      extension={draftMarkdown}
      math
      renderMermaid={false}
      singleTildeStrikethrough={false}
      unknownHtmlAsText
    />
  )
}

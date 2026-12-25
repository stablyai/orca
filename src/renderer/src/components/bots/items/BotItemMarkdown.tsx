// An item's description or comment, drawn by chat's own Markdown so it reads and links as chat does.
import { memo, useMemo } from 'react'
import { cn } from '@/lib/class-names'
import { NativeChatMarkdown } from '../../native-chat/markdown/NativeChatMarkdown'
import { NativeChatDeferredCodeBlock } from '../../native-chat/markdown/code/NativeChatCodeBlock'
import {
  BotItemCommentImageLabel,
  BotItemInlineCommentImage,
  useBotItemInlineImageResolver
} from './BotItemCommentImages'

// Chat spacing, tightened for item cards: no outer block margins, smaller gaps around code and headings.
const ITEM_DENSITY =
  'text-[13px] leading-[19px] text-foreground [&>:first-child]:mt-0 [&>:last-child]:mb-0 [&_[data-native-chat-code-block]]:my-2 [&_:is(h1,h2,h3,h4,h5,h6)]:mt-3 [&_:is(h1,h2,h3,h4,h5,h6)]:mb-1'

/** For a note under an event: the event body's muted tone on every part. */
export const BOT_ITEM_MARKDOWN_MUTED = 'text-muted-foreground [&_*]:text-muted-foreground'

// Memoized: the comment box and live item updates re-render the pane, never an unchanged text.
export const BotItemMarkdown = memo(function BotItemMarkdown({
  text,
  className,
  commentImages
}: {
  text: string
  className?: string
  commentImages?: 'inline' | 'compact'
}): React.JSX.Element {
  const resolve = useBotItemInlineImageResolver()
  const renderImages = useMemo(() => {
    if (commentImages === 'inline') {
      return {
        component: BotItemInlineCommentImage,
        isInteractive: (src: string | undefined) => resolve?.(src) !== undefined
      }
    }
    return commentImages === 'compact' ? { component: BotItemCommentImageLabel } : true
  }, [commentImages, resolve])
  return (
    <NativeChatMarkdown
      content={text}
      variant="document"
      renderCodeBlock={NativeChatDeferredCodeBlock}
      linkifyFilePaths
      renderImages={renderImages}
      className={cn(ITEM_DENSITY, className)}
    />
  )
})

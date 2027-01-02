// An item's description or comment, drawn by chat's own Markdown so it reads and links as chat does.
import { memo } from 'react'
import { cn } from '@/lib/class-names'
import {
  NativeChatMarkdown,
  type NativeChatMarkdownImageRenderer
} from '@/components/native-chat/markdown/NativeChatMarkdown'
import { NativeChatDeferredCodeBlock } from '../../native-chat/markdown/code/NativeChatCodeBlock'

// Chat spacing, tightened for item cards: no outer block margins, smaller gaps around code and headings.
const ITEM_DENSITY =
  'text-[13px] leading-[19px] text-foreground [&>:first-child]:mt-0 [&>:last-child]:mb-0 [&_[data-native-chat-code-block]]:my-2 [&_:is(h1,h2,h3,h4,h5,h6)]:mt-3 [&_:is(h1,h2,h3,h4,h5,h6)]:mb-1 [&_:is(td,th)_[data-bot-item-inline-image]]:my-0.5 [&_:is(td,th)_[data-bot-item-inline-image]]:max-w-[min(220px,100%)] [&_:is(td,th)_[data-bot-item-inline-image]_img]:max-h-[140px]'

/** For a note under an event: the event body's muted tone on every part. */
export const BOT_ITEM_MARKDOWN_MUTED = 'text-muted-foreground [&_*]:text-muted-foreground'

// Memoized: the comment box and live item updates re-render the pane, never an unchanged text.
export const BotItemMarkdown = memo(function BotItemMarkdown({
  text,
  className,
  renderImage
}: {
  text: string
  className?: string
  renderImage?: NativeChatMarkdownImageRenderer
}): React.JSX.Element {
  return (
    <NativeChatMarkdown
      content={text}
      variant="document"
      renderCodeBlock={NativeChatDeferredCodeBlock}
      linkifyFilePaths
      renderImage={renderImage}
      // Comment images only resolve against the comment's own attachments, so the shared host-link
      // preview node would be rejected and its link peek suppressed with no inline image to show.
      linkedImagePreviews={renderImage === undefined}
      className={cn(ITEM_DENSITY, className)}
    />
  )
})

import { useContext } from 'react'
import { ArrowUp, PanelTopOpen } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '../../../../lib/class-names'
import { useTranslate } from '../../../../i18n/use-translate'
import { NativeChatCopyButton } from './NativeChatCopyButton'
import { NativeChatReplyAction } from './NativeChatReplyAction'
import { NativeChatReplyBotContext } from '../../composer/reply/native-chat-reply-context'
import { NativeChatMessageTimestamp } from '../rows/NativeChatMessageTimestamp'
import { withoutNativeChatVisualDirectiveLines } from '../../../../../../shared/native-chat/visuals/native-chat-visual-directive'

// Row actions sit a step paler than faint text (about 3:1), so they read as chrome under the reply.
const ROW_ACTION_TONE = 'text-chat-hint'

export function NativeChatAgentControls({
  markdown,
  messageId,
  timestamp,
  onScrollToTop,
  onOpenReply,
  action,
  className
}: {
  markdown: string
  /** Offers Reply when set; image-only responses have nothing to quote. */
  messageId?: string
  timestamp: number | null
  onScrollToTop: () => void
  onOpenReply?: () => void
  /** A row action of its own, drawn beside Copy (Fork). */
  action?: React.ReactNode
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const replyBot = useContext(NativeChatReplyBotContext)
  const openReplyLabel = t(
    'components.native-chat.agentReplyTab.open',
    'Open reply in Markdown tab'
  )
  const scrollToTopLabel = t(
    'components.native-chat.scrollMessageToTop',
    'Scroll this message to top'
  )
  return (
    // Row chrome, not transcript: find skips it. Pulled left by a button's 5px inset so the first 14px glyph sits on the reply's edge.
    <div
      data-native-chat-find-skip
      data-native-chat-reply-actions
      className={cn('-ml-1.25 flex h-5 items-center gap-1', className)}
    >
      {/* A visual line means nothing pasted outside Orca, so the copy leaves it out. An image-only
          response has nothing to copy, so it has no Copy. */}
      {markdown.length > 0 ? (
        <NativeChatCopyButton
          text={withoutNativeChatVisualDirectiveLines(markdown)}
          className={ROW_ACTION_TONE}
        />
      ) : null}
      {messageId && markdown.length > 0 ? (
        <NativeChatReplyAction
          source={{
            messageId,
            author: 'agent',
            text: withoutNativeChatVisualDirectiveLines(markdown),
            ...replyBot
          }}
          className={ROW_ACTION_TONE}
        />
      ) : null}
      {onOpenReply ? (
        <Tooltip>
          <TooltipTrigger asChild aria-describedby={undefined}>
            <button
              type="button"
              onClick={onOpenReply}
              aria-label={openReplyLabel}
              className="flex size-6 shrink-0 items-center justify-center rounded-md text-chat-hint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <PanelTopOpen className="size-3.5" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {openReplyLabel}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {action}
      <Tooltip>
        <TooltipTrigger asChild aria-describedby={undefined}>
          <button
            type="button"
            onClick={onScrollToTop}
            aria-label={scrollToTopLabel}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-chat-hint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowUp className="size-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {scrollToTopLabel}
        </TooltipContent>
      </Tooltip>
      <NativeChatMessageTimestamp timestamp={timestamp} />
    </div>
  )
}

import { useContext } from 'react'
import { cn } from '../../../../lib/class-names'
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
  action,
  className
}: {
  markdown: string
  /** Offers Reply when set; image-only responses have nothing to quote. */
  messageId?: string
  timestamp: number | null
  /** A row action of its own, drawn beside Copy (Fork). */
  action?: React.ReactNode
  className?: string
}): React.JSX.Element {
  const replyBot = useContext(NativeChatReplyBotContext)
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
      {action}
      <NativeChatMessageTimestamp
        timestamp={timestamp}
        className="transition-opacity can-hover:opacity-0 group-hover:opacity-100 [.group:has(:focus-visible)_&]:opacity-100"
      />
    </div>
  )
}

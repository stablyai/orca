import { useMemo } from 'react'
import { ArrowUpRight, Quote } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { requestNativeChatMessageReveal } from '../composer/reply/native-chat-reply-context'
import { nativeChatSentQuotes } from './native-chat-quote-sources'

/** One compact line per sent "Add to chat" quote whose message is known; it shows that message again. */
export function NativeChatSentQuoteSources({
  markdown
}: {
  markdown: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const quotes = useMemo(() => nativeChatSentQuotes(markdown), [markdown])
  if (quotes.length === 0) {
    return null
  }
  const showOriginal = t('components.native-chat.reply.showOriginal', 'Show the original message')
  return (
    <div className="mb-1.5 flex min-w-0 flex-col items-start gap-0.5" data-native-chat-find-skip>
      {quotes.map(({ line, messageIds, firstLine }) => (
        <button
          key={line}
          type="button"
          title={showOriginal}
          aria-label={`${showOriginal}: ${firstLine}`}
          onClick={(event) => {
            // detail 0: activated from the keyboard (Enter or Space), not a pointer click.
            const from = event.currentTarget
            const options = { probe: false, focus: event.detail === 0 }
            // The newest source this chat holds: the same text may come from another chat too.
            const found = messageIds.some((messageId) =>
              requestNativeChatMessageReveal(from, { messageId }, options)
            )
            if (!found) {
              toast.info(t('nativeChat.linkedMessageMissing', "Couldn't find that message."))
            }
          }}
          className={cn(
            'group/quote flex min-w-0 max-w-full items-center gap-1 rounded-sm text-left text-xs text-muted-foreground',
            'hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
          )}
        >
          <Quote aria-hidden className="size-3 shrink-0" />
          <span className="truncate group-hover/quote:underline group-focus-visible/quote:underline">
            {firstLine}
          </span>
          <ArrowUpRight aria-hidden className="size-3 shrink-0 opacity-70" />
        </button>
      ))}
    </div>
  )
}

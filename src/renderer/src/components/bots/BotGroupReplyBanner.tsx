import { useEffect } from 'react'
import { CornerUpLeft, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { cn } from '@/lib/class-names'

export type BotGroupReplyTarget = {
  messageId: string
  operationId?: string
  botId?: string
  authorName: string
  previewText: string
}

/** Compact reply-target context bar docked above the unified Bot Group bottom composer. */
export function BotGroupReplyBanner({
  target,
  onCancel,
  className
}: {
  target: BotGroupReplyTarget | null
  onCancel: () => void
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()

  useEffect(() => {
    if (!target) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        onCancel()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [target, onCancel])

  if (!target) {
    return null
  }

  const cancelLabel = t('bots.groups.thread.cancelReply', 'Cancel reply')
  const replyingTo = t('bots.groups.thread.replyingTo', 'Replying to {{author}}', {
    author: target.authorName
  })

  return (
    <div
      role="group"
      aria-label={replyingTo}
      data-bot-group-reply-banner=""
      data-reply-message-id={target.messageId}
      data-reply-operation-id={target.operationId}
      className={cn(
        'mx-auto mb-1.5 flex w-full max-w-(--chat-content-max-width) min-w-0 items-center gap-2 rounded-lg border border-border/80 bg-muted/65 py-1.5 pr-1.5 pl-2.5 text-xs text-chat-foreground-faint',
        className
      )}
    >
      <CornerUpLeft aria-hidden className="size-3.5 shrink-0 text-chat-foreground-faint" />
      <span className="shrink-0 font-medium text-chat-foreground">{replyingTo}</span>
      {target.previewText ? (
        <>
          <span aria-hidden className="shrink-0 opacity-60">
            :
          </span>
          <span
            className="min-w-0 flex-1 truncate text-chat-foreground-faint"
            title={target.previewText}
          >
            “{target.previewText}”
          </span>
        </>
      ) : (
        <span className="flex-1" />
      )}
      <button
        type="button"
        aria-label={cancelLabel}
        title={cancelLabel}
        onClick={onCancel}
        className="flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  )
}

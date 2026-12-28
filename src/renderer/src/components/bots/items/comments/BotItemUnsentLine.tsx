// Under a comment that wasn't sent: why and Retry as one button, which stays in place (and keeps focus)
// while it retries. Discard waits in its own room until the card is hovered or focused.
import { useEffect, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  createBotItemSendingCueHook,
  type BotItemPendingCommentNotice
} from '#shared/bots/items/bot-item-pending-comment-row'

type UnsentNotice = Extract<BotItemPendingCommentNotice, { kind: 'failure' | 'sending' }>

export function BotItemUnsentLine({
  notice,
  offline,
  onRetry,
  onDiscard
}: {
  /** `sending` here is a retry; a first send has nothing to keep in place. */
  notice: UnsentNotice
  offline: boolean
  onRetry?: () => void
  onDiscard?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const retrying = notice.kind === 'sending'
  return (
    <div
      role={retrying ? 'status' : 'alert'}
      className="mt-1 -mb-1 -ml-2 flex min-h-6 items-center text-xs @max-[240px]/item-activity:flex-wrap"
    >
      <Button
        type="button"
        variant="ghost-on-accent"
        size="xs"
        className="h-auto min-h-6 min-w-0 shrink text-left whitespace-normal aria-busy:pointer-events-none"
        disabled={offline}
        // Not `disabled`: that would drop focus while it retries.
        aria-busy={retrying || undefined}
        onClick={retrying ? undefined : onRetry}
      >
        {retrying ? (
          <RetryingWords key={notice.showAt} showAt={notice.showAt} />
        ) : (
          <FailedWords notice={notice} dim={offline} />
        )}
      </Button>
      {retrying ? null : (
        <span className="shrink-0 opacity-0 group-focus-within/comment:opacity-100 group-hover/comment:opacity-100 pointer-coarse:opacity-100">
          <Button
            type="button"
            variant="ghost-on-accent"
            size="xs"
            disabled={offline}
            onClick={onDiscard}
          >
            <span className={cn('text-muted-foreground', offline && 'opacity-50')}>
              {t('bots.items.activity.discard', 'Discard')}
            </span>
          </Button>
        </span>
      )}
    </div>
  )
}

const WORDS = 'flex min-w-0 items-center gap-1.5 text-muted-foreground'

function FailedWords({
  notice,
  dim = false
}: {
  notice?: Extract<UnsentNotice, { kind: 'failure' }>
  dim?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className={cn(WORDS, dim && 'opacity-50')}>
      <CircleAlert aria-hidden className="size-3.5 text-destructive" />
      <span className="min-w-0 break-words">
        {notice?.uploadFailureReason === 'stalled'
          ? t(
              'components.native-chat.composer.uploadStalled',
              'Upload stalled — check your connection and retry'
            )
          : notice?.uploadFailed
            ? t('components.native-chat.composer.uploadFailed', 'Upload failed')
            : t('bots.items.activity.notSent', 'Not sent')}
      </span>{' '}
      <span className="ml-0.5 text-foreground">{t('bots.items.activity.retry', 'Retry')}</span>
    </span>
  )
}

const useRetryCue = createBotItemSendingCueHook({ useEffect, useState })

function RetryingWords({ showAt }: { showAt: number }): React.JSX.Element {
  const t = useTranslate()
  return useRetryCue(showAt) ? (
    <span className={WORDS}>
      <LoadingSpinner className="size-3.5" />
      {t('bots.items.ask.sending', 'Sending…')}
    </span>
  ) : (
    <FailedWords dim />
  )
}

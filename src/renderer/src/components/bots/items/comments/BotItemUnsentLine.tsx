// Under a comment that wasn't sent: why and Retry, which stays in place (and keeps focus)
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
  // Too long to share a narrow row with its buttons, so they go under it.
  const uploadFailed = notice.kind === 'failure' && notice.uploadFailed === true
  return (
    <div
      role={retrying ? 'status' : 'alert'}
      className={cn(
        'mt-1 -mb-1 -ml-2 flex min-h-6 items-center text-xs',
        uploadFailed && '@max-[320px]/item-activity:flex-wrap'
      )}
    >
      {uploadFailed ? (
        <span
          className={cn(
            WORDS,
            'ml-2 @max-[320px]/item-activity:basis-full',
            offline && 'opacity-50'
          )}
        >
          <FailedReason notice={notice} />
        </span>
      ) : null}
      <Button
        type="button"
        variant="muted-field-icon"
        size="xs"
        className={cn(
          'h-auto min-h-6 text-left whitespace-normal aria-busy:pointer-events-none',
          !uploadFailed && 'min-w-0 shrink'
        )}
        disabled={offline}
        // Not `disabled`: that would drop focus while it retries.
        aria-busy={retrying || undefined}
        onClick={retrying ? undefined : onRetry}
      >
        {retrying ? (
          <RetryingWords key={notice.showAt} showAt={notice.showAt} />
        ) : uploadFailed ? (
          <span className="text-foreground">{t('bots.items.activity.retry', 'Retry')}</span>
        ) : (
          <FailedWords notice={notice} />
        )}
      </Button>
      {retrying ? null : (
        <span className="shrink-0 opacity-0 group-focus-within/comment:opacity-100 group-hover/comment:opacity-100 pointer-coarse:opacity-100">
          <Button
            type="button"
            variant="muted-field-icon"
            size="xs"
            disabled={offline}
            onClick={onDiscard}
          >
            <span className="text-muted-foreground">
              {t('bots.items.activity.discard', 'Discard')}
            </span>
          </Button>
        </span>
      )}
    </div>
  )
}

const WORDS = 'flex min-w-0 items-center gap-1.5 text-muted-foreground'

type FailureNotice = Extract<UnsentNotice, { kind: 'failure' }>

function FailedReason({ notice }: { notice?: FailureNotice }): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <CircleAlert aria-hidden className="size-3.5 shrink-0 text-destructive" />
      <span className="min-w-0 break-words">
        {notice?.uploadFailureReason === 'stalled'
          ? t(
              'components.native-chat.composer.uploadStalled',
              'Upload stalled — check your connection and retry'
            )
          : notice?.uploadFailed
            ? t('components.native-chat.composer.uploadFailed', 'Upload failed')
            : t('bots.items.activity.notSent', 'Not sent')}
      </span>
    </>
  )
}

function FailedWords({
  notice,
  dim = false
}: {
  notice?: FailureNotice
  dim?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className={cn(WORDS, dim && 'opacity-50')}>
      <FailedReason notice={notice} />{' '}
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

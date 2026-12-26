import { useEffect, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  createBotItemSendingCueHook,
  type BotItemPendingCommentNotice
} from '../../../../../shared/bots/items/bot-item-pending-comment-row'

const useBotItemSendingCue = createBotItemSendingCueHook({ useEffect, useState })

/** What a comment the host hasn't confirmed says: Sending… once it takes a moment, or Not sent with
 *  Retry and Discard. */
export function BotItemPendingNotice({
  notice,
  onRetry,
  onDiscard,
  offline = false
}: {
  notice: BotItemPendingCommentNotice | null | undefined
  onRetry?: () => void
  onDiscard?: () => void
  /** The host is down: Retry and Discard wait until it is back. */
  offline?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (notice?.kind === 'uploading') {
    return (
      <div role="status" className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
        <span>
          {t('components.native-chat.composer.waitingForUpload', 'Waiting for upload to finish…')}
        </span>
        <button
          type="button"
          disabled={offline}
          className="hover:underline disabled:pointer-events-none disabled:opacity-50"
          onClick={onDiscard}
        >
          {t('bots.items.activity.discard', 'Discard')}
        </button>
      </div>
    )
  }
  if (notice?.kind === 'sending') {
    return <SendingNote key={notice.showAt} showAt={notice.showAt} />
  }
  if (notice?.kind !== 'failure') {
    return null
  }
  return (
    // Desktop post never marks delivery ambiguous, so every failure here can be retried.
    <div className="mt-2 space-y-1.5 text-xs">
      <div role="alert" className="flex items-start gap-1.5 [overflow-wrap:anywhere]">
        <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" />
        {notice.uploadFailureReason === 'stalled'
          ? t(
              'components.native-chat.composer.uploadStalled',
              'Upload stalled — check your connection and retry'
            )
          : notice.uploadFailed
            ? t('components.native-chat.composer.uploadFailed', 'Upload failed')
            : t('bots.items.activity.notSent', 'Not sent.')}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" variant="outline" size="xs" disabled={offline} onClick={onRetry}>
          {t('bots.items.activity.retry', 'Retry')}
        </Button>
        <Button
          type="button"
          variant="ghost-muted"
          size="xs"
          disabled={offline}
          onClick={onDiscard}
        >
          {t('bots.items.activity.discard', 'Discard')}
        </Button>
      </div>
    </div>
  )
}

function SendingNote({ showAt }: { showAt: number }): React.JSX.Element | null {
  const t = useTranslate()
  return useBotItemSendingCue(showAt) ? (
    <p role="status" className="mt-1.5 text-xs text-muted-foreground">
      {t('bots.items.ask.sending', 'Sending…')}
    </p>
  ) : null
}

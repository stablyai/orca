import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  createBotItemSendingCueHook,
  type BotItemPendingCommentNotice
} from '../../../../../shared/bots/bot-item-pending-comment-row'

const useBotItemSendingCue = createBotItemSendingCueHook({ useEffect, useState })

/** What a comment the host hasn't confirmed says: Sending… once it takes a moment, or Not sent with
 *  Retry and Discard. */
export function BotItemPendingNotice({
  notice,
  onRetry,
  onDiscard
}: {
  notice: BotItemPendingCommentNotice | null | undefined
  onRetry?: () => void
  onDiscard?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (notice?.kind === 'uploading') {
    return (
      <div role="status" className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
        <span>
          {t('components.native-chat.composer.waitingForUpload', 'Waiting for upload to finish…')}
        </span>
        <button type="button" className="hover:underline" onClick={onDiscard}>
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
    <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
      <span>
        {notice.uploadFailureReason === 'stalled'
          ? t(
              'components.native-chat.composer.uploadStalled',
              'Upload stalled — check your connection and retry'
            )
          : notice.uploadFailed
            ? t('components.native-chat.composer.uploadFailed', 'Upload failed')
            : t('bots.items.activity.notSent', 'Not sent.')}
      </span>
      <button
        type="button"
        className="font-medium text-foreground hover:underline"
        onClick={onRetry}
      >
        {t('bots.items.activity.retry', 'Retry')}
      </button>
      <button type="button" className="hover:underline" onClick={onDiscard}>
        {t('bots.items.activity.discard', 'Discard')}
      </button>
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

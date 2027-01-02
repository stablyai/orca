// What couldn't be read, said where it would be, with Retry: the whole item, or its Activity in part or whole.
import { useEffect, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  createBotItemSendingCueHook,
  RETRY_CUE_DELAY_MS
} from '#shared/bots/items/bot-item-pending-comment-row'
import { BOT_ITEM_GUTTER } from './bot-item-gutter'
import { useBotItemOffline } from './bot-item-offline-context'

export function BotItemReadFailed({ onRetry }: { onRetry: () => void }): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotItemOffline()
  return (
    <div
      role="alert"
      className={cn(
        'flex items-center gap-2 py-1.5 text-xs text-muted-foreground',
        BOT_ITEM_GUTTER
      )}
    >
      <span className="min-w-0 flex-1">
        {t('bots.items.view.readFailed', "Couldn't read this item.")}
      </span>
      <Button variant="outline" size="xs" disabled={offline} onClick={onRetry}>
        {t('bots.items.retry', 'Retry')}
      </Button>
    </div>
  )
}

/** Activity that didn't load, as a card in the list: outlined where comments are filled, so it isn't
 *  taken for one. The border takes a pixel of the padding, so both are the same size. */
export function BotItemActivityFailed({
  part,
  reason,
  retrying = false,
  onRetry
}: {
  part: 'activity' | 'earlier'
  reason?: string
  retrying?: boolean
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotItemOffline()
  return (
    <div
      role="alert"
      className="my-1.5 flex items-center gap-2 rounded-[12px] border border-destructive/40 px-[15px] py-[13px] text-[13px] leading-5"
    >
      <span
        aria-hidden
        className="flex size-5 shrink-0 items-center justify-center text-muted-foreground"
      >
        {retrying ? <RetryingIcon /> : <FailedIcon />}
      </span>
      {/* Retry goes under the words when their longest one leaves it no room. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5">
        <span title={reason} className="min-w-min flex-1 font-medium text-foreground">
          {part === 'activity'
            ? t('bots.items.view.activityFailed', "Couldn't load activity")
            : t('bots.items.view.earlierFailed', "Couldn't load earlier activity")}
        </span>
        <Button
          variant="outline"
          size="xs"
          className="-my-0.5 aria-disabled:pointer-events-none"
          disabled={offline}
          // Not `disabled`: that would drop focus while it retries.
          aria-disabled={retrying || undefined}
          onClick={retrying ? undefined : onRetry}
        >
          {t('bots.items.retry', 'Retry')}
        </Button>
      </div>
    </div>
  )
}

function FailedIcon(): React.JSX.Element {
  return <CircleAlert className="size-4 text-destructive" />
}

const useRetryCue = createBotItemSendingCueHook({ useEffect, useState })

function RetryingIcon(): React.JSX.Element {
  const [showAt] = useState(() => Date.now() + RETRY_CUE_DELAY_MS)
  return useRetryCue(showAt) ? <LoadingSpinner className="size-4" /> : <FailedIcon />
}

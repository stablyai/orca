// Retry / Dismiss actions for Lark messages that did not reach a chat or may already have run.
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import type { Bot, BotLarkApp } from '../../../../../shared/bot-types'
import type { ConnectorLarkAppStatus } from '../../../../../shared/connector-bot-lark-contract'
import { botErrorMessage } from '../bot-presentation'

export function LarkReviewPanel({
  bot,
  app,
  review
}: {
  bot: Bot
  app: BotLarkApp
  review: NonNullable<ConnectorLarkAppStatus['review']>
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const act = (method: 'retryReview' | 'dismissReview'): void => {
    setBusy(true)
    const calls = botLarkCalls(bot.hostId)
    void calls[method]({ appId: app.appId })
      .then((result) => {
        if (!result.ok) {
          toast.error(botErrorMessage(result.error))
          return
        }
        return refreshBotLark(bot.hostId)
      })
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setBusy(false))
  }
  const unknown = review.count - review.retryable
  return (
    <div className="mb-3 space-y-2 rounded-md border border-border p-2" role="status">
      {review.retryable > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'bots.lark.review.retryable',
            '{{count}} Feishu/Lark messages didn’t reach a chat. Retry sends them again; Dismiss drops them.',
            {
              count: review.retryable,
              defaultValue_one:
                'A Feishu/Lark message didn’t reach a chat. Retry sends it again; Dismiss drops it.'
            }
          )}
        </p>
      ) : null}
      {unknown > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'bots.lark.review.unknown',
            '{{count}} Feishu/Lark messages may not have been answered. Check the DM and the chat, then dismiss.',
            {
              count: unknown,
              defaultValue_one:
                'A Feishu/Lark message may not have been answered. Check the DM and the chat, then dismiss.'
            }
          )}
        </p>
      ) : null}
      <div className="flex gap-2">
        {review.retryable > 0 ? (
          <Button size="sm" disabled={busy} onClick={() => act('retryReview')}>
            {t('bots.lark.review.retry', 'Retry')}
          </Button>
        ) : null}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => act('dismissReview')}>
          {t('bots.lark.review.dismiss', 'Dismiss')}
        </Button>
      </div>
    </div>
  )
}

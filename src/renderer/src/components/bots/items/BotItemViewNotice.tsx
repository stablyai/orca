import { useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import { botItemDraftRecovery } from './bot-item-comment-draft'
import type { BotItemViewRead } from './use-bot-item-view'

export function BotItemDeletedNotice(): React.JSX.Element {
  const t = useTranslate()
  return (
    <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
      {t('bots.items.view.deleted', 'This item was deleted.')}
    </p>
  )
}

export function BotItemViewNotice({
  bot,
  uid,
  view,
  previousBot
}: {
  bot: BotRef
  uid: string
  view: BotItemViewRead
  previousBot?: BotRef
}): React.JSX.Element | null {
  if (view.deleted) {
    return <BotItemDeletedNotice />
  }
  if (!view.refreshed || view.failed || !view.item) {
    return null
  }
  const recovery = botItemDraftRecovery(bot, uid, view.item, view.events, previousBot)
  return recovery ? <BotItemDraftRecovery recovery={recovery} /> : null
}

function BotItemDraftRecovery({
  recovery
}: {
  recovery: NonNullable<ReturnType<typeof botItemDraftRecovery>>
}): React.JSX.Element | null {
  const t = useTranslate()
  const available = useSyncExternalStore(recovery.subscribe, recovery.available)
  return available ? (
    <div className="flex items-center gap-2 px-3.5 py-1.5 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1">
        {t(
          'bots.items.comment.previousDraft',
          'You have an unsent comment from before reassignment.'
        )}
      </span>
      <Button variant="outline" size="xs" onClick={recovery.recover}>
        {t('bots.items.comment.recoverDraft', 'Recover draft')}
      </Button>
    </div>
  ) : null
}

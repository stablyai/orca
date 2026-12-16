import { useEffect, useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { useBotItemWaitDraft } from './BotItemStatusNoteDialog'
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
  previousBot,
  recoverWait
}: {
  bot: BotRef
  uid: string
  view: BotItemViewRead
  previousBot?: BotRef
  recoverWait: ((item: BotItem, text: string) => void) | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const { draft, discard } = useBotItemWaitDraft()
  if (view.deleted) {
    return <BotItemDeletedNotice />
  }
  const { item } = view
  if (!view.refreshed || view.failed || item?.uid !== uid || item.owner.botId !== bot.id) {
    return null
  }
  const recovery = botItemDraftRecovery(bot, uid, item, view, previousBot)
  return (
    <>
      {recovery ? <BotItemDraftRecovery recovery={recovery} view={view} /> : null}
      {recoverWait && draft?.owners.has(uid) && !draft.submitting ? (
        <DraftNotice onRecover={() => recoverWait(item, draft.text)} onDiscard={discard}>
          {t('bots.items.wait.previousDraft', 'You have an unsent Waiting note.')}
        </DraftNotice>
      ) : null}
    </>
  )
}

function BotItemDraftRecovery({
  recovery,
  view
}: {
  recovery: NonNullable<ReturnType<typeof botItemDraftRecovery>>
  view: BotItemViewRead
}): React.JSX.Element | null {
  const t = useTranslate()
  const available = useSyncExternalStore(recovery.subscribe, recovery.available)
  const { events, loadEarlier } = view
  const earliest = events[0]?.id
  useEffect(() => {
    if (available === null) {
      loadEarlier()
    }
  }, [available, earliest, loadEarlier])
  return available ? (
    <DraftNotice onRecover={recovery.recover}>
      {t(
        'bots.items.comment.previousDraft',
        'You have an unsent comment from before reassignment.'
      )}
    </DraftNotice>
  ) : null
}

function DraftNotice({
  children,
  onRecover,
  onDiscard
}: {
  children: React.ReactNode
  onRecover: () => void
  onDiscard?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center gap-2 px-3.5 py-1.5 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1">{children}</span>
      {onDiscard ? (
        <Button variant="ghost" size="xs" onClick={onDiscard}>
          {t('bots.items.activity.discard', 'Discard')}
        </Button>
      ) : null}
      <Button variant="outline" size="xs" onClick={onRecover}>
        {t('bots.items.comment.recoverDraft', 'Recover draft')}
      </Button>
    </div>
  )
}

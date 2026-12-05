// The owner's approval card for `orca bot delete --offer`. Only this button calls bots.delete, and
// the host accepts that call only from an owner client with the card's offer id and fingerprint.
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { deleteBot, useBots } from '@/lib/bot-catalog'
import type { BotDeleteOffer } from '../../../../shared/bots/bot-delete-offer'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { botErrorMessage } from '../bots/bot-presentation'

function lines(offer: BotDeleteOffer, t: ReturnType<typeof useTranslate>): string[] {
  return [
    t('components.native-chat.botDeleteOffer.home', 'Home folder: {{path}} ({{state}})', {
      path: offer.homePath,
      state: offer.deleteHome
        ? t('components.native-chat.botDeleteOffer.willDelete', 'will be deleted')
        : t('components.native-chat.botDeleteOffer.kept', 'kept')
    }),
    t('components.native-chat.botDeleteOffer.worktrees', 'Linked worktrees: {{count}} (all kept)', {
      count: offer.worktrees.length
    }),
    ...offer.worktrees.map(
      (entry) =>
        `  ${entry.name}  ${entry.branch}  ${entry.agent ?? `${entry.terminals} terminal(s)`}  ${entry.path}`
    ),
    offer.workers.length > 0
      ? t('components.native-chat.botDeleteOffer.workers', 'Workers: {{list}}', {
          list: offer.workers.map((worker) => `${worker.title} (${worker.state})`).join(', ')
        })
      : t('components.native-chat.botDeleteOffer.noWorkers', 'Workers: none active'),
    offer.items.length > 0
      ? t('components.native-chat.botDeleteOffer.items', 'Open items: {{list}}', {
          list: offer.items.map((item) => `#${item.number} ${item.status} ${item.title}`).join(', ')
        })
      : t('components.native-chat.botDeleteOffer.noItems', 'Open items: none'),
    t('components.native-chat.botDeleteOffer.chats', 'Chats: {{open}} open, {{closed}} closed', {
      open: offer.chats.open,
      closed: offer.chats.closed
    })
  ]
}

export function NativeChatBotDeleteOfferCard({
  offer,
  fallback
}: {
  offer: BotDeleteOffer
  messageId?: string
  fallback?: string
}): React.JSX.Element {
  const t = useTranslate()
  const bots = useBots()
  const [deleting, setDeleting] = useState(false)
  const [deleted, setDeleted] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const complete = Object.values(offer.coverage).every((value) =>
    Array.isArray(value) ? value.length === 0 : Boolean(value)
  )
  const remove = (): void => {
    if (deleting || deleted || !complete) {
      return
    }
    setDeleting(true)
    const target = bots.find((bot) => bot.id === offer.botId) ?? {
      id: offer.botId,
      hostId: offer.hostId as ExecutionHostId
    }
    void deleteBot(target, {
      deleteFolder: offer.deleteHome,
      deleteOfferId: offer.offerId,
      fingerprint: offer.fingerprint
    })
      .then(
        () => setDeleted(true),
        (error: unknown) => {
          const message = botErrorMessage(error)
          setFailed(message)
          toast.error(message)
        }
      )
      .finally(() => setDeleting(false))
  }
  return (
    <div className="rounded-lg border border-border bg-card p-3 text-sm">
      <div className="font-medium">
        {deleted
          ? t('components.native-chat.botDeleteOffer.deleted', 'Deleted {{name}}', {
              name: offer.botName
            })
          : t('components.native-chat.botDeleteOffer.heading', 'Delete {{name}}?', {
              name: offer.botName
            })}
      </div>
      {deleted ? null : (
        <>
          <div className="mt-1 text-muted-foreground">
            {t(
              'components.native-chat.botDeleteOffer.intro',
              'This removes the bot and closes its chats. Worktrees stay.'
            )}
          </div>
          <ul className="mt-2 space-y-0.5 text-muted-foreground">
            {lines(offer, t).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {complete ? null : (
            <div className="mt-2 text-destructive">
              {t(
                'components.native-chat.botDeleteOffer.incomplete',
                'The impact could not be read completely: {{missing}}. Refresh the card before deleting.',
                { missing: offer.coverage.missing.join(', ') }
              )}
            </div>
          )}
          {failed ? <div className="mt-2 text-destructive">{failed}</div> : null}
          <div className="mt-3">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={deleting || !complete}
              onClick={remove}
            >
              {deleting
                ? t('components.native-chat.botDeleteOffer.deleting', 'Deleting…')
                : t('components.native-chat.botDeleteOffer.delete', 'Delete bot')}
            </Button>
          </div>
        </>
      )}
      {fallback ? <div className="sr-only">{fallback}</div> : null}
    </div>
  )
}

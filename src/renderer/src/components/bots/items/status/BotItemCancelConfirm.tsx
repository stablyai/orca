import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import {
  botItemLinksOnePerChain,
  formatBotItemNumber,
  type BotItem
} from '../../../../../../shared/bots/items/bot-items'

export function BotItemCancelConfirm({
  item,
  onKeep,
  onConfirm
}: {
  item: BotItem
  onKeep: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const workers = botItemLinksOnePerChain(item.links).filter((link) => link.kind === 'dispatch')
  const running = workers.filter((worker) => worker.state === 'working').length
  const unknown = workers.some((worker) => worker.state === 'unknown')
  return (
    <Dialog open onOpenChange={(open) => !open && onKeep()}>
      <DialogContent size="confirm" scrollable>
        <DialogHeader>
          <DialogTitle>
            {t('bots.items.cancel.title', 'Cancel item {{number}}?', {
              number: formatBotItemNumber(item.number)
            })}
          </DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {item.title}
            {running > 0 ? (
              <span className="mt-2 block text-foreground">
                {t(
                  'bots.items.cancel.running',
                  '{{count}} workers are running. Canceling may stop them.',
                  {
                    count: running,
                    defaultValue_one: '{{count}} worker is running. Canceling may stop it.'
                  }
                )}
              </span>
            ) : null}
            {unknown ? (
              <span className="mt-2 block">
                {t('bots.items.cancel.unknown', 'A linked worker may still be running.')}
              </span>
            ) : null}
            {item.status === 'needs_you' && item.question?.decisions?.length ? (
              <span className="mt-2 block">
                {t(
                  'bots.items.cancel.question',
                  'This cancels the entire item, including the open question.'
                )}
              </span>
            ) : null}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onKeep}>
            {t('bots.items.cancel.keep', 'Keep')}
          </Button>
          <Button size="sm" onClick={onConfirm}>
            {t('bots.items.row.cancel', 'Cancel item')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

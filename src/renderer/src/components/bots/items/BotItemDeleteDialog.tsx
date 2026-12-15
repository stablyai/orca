// Confirmation prompt before permanently deleting closed bot items.
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import { formatBotItemNumber, type BotItem } from '../../../../../shared/bots/bot-items'
import { botErrorMessage } from '../bot-presentation'
import { botItemsByBot, deleteBotItems } from './bot-item-bulk-writes'

/** Confirms before running permanent deletion on one or more closed items. */
export function useBotItemDelete(onDelete: (items: readonly BotItem[]) => Promise<void>): {
  ask: (items: readonly BotItem[]) => void
  dialog: React.JSX.Element
} {
  const [pending, setPending] = useState<readonly BotItem[] | null>(null)
  const [deleting, setDeleting] = useState(false)
  return {
    ask: (items) => {
      if (items.length > 0 && !deleting) {
        setPending(items)
      }
    },
    dialog: (
      <BotItemDeleteDialog
        items={pending}
        deleting={deleting}
        onConfirm={async (items) => {
          setDeleting(true)
          try {
            await onDelete(items)
          } finally {
            setDeleting(false)
            setPending(null)
          }
        }}
        onClose={() => {
          if (!deleting) {
            setPending(null)
          }
        }}
      />
    )
  }
}

/** Confirms and deletes closed items grouped by owning bot, reporting errors via toast. */
export function useBotItemsDeleteAction(
  botOf: BotRef | ((item: BotItem) => BotRef),
  onDeleted?: (deletedUids: ReadonlySet<string>) => void
): { ask: (items: readonly BotItem[]) => void; dialog: React.JSX.Element } {
  return useBotItemDelete(async (items) => {
    try {
      await Promise.all(
        botItemsByBot(items, botOf).map(([ref, mine]) =>
          deleteBotItems(
            ref,
            mine.map((item) => item.uid)
          )
        )
      )
      onDeleted?.(new Set(items.map((item) => item.uid)))
    } catch (error) {
      toast.error(botErrorMessage(error))
    }
  })
}

function BotItemDeleteDialog({
  items,
  deleting,
  onConfirm,
  onClose
}: {
  items: readonly BotItem[] | null
  deleting: boolean
  onConfirm: (items: readonly BotItem[]) => Promise<void>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  // Keep the last opened items mounted through Radix's close animation so copy never flashes empty.
  const [shown, setShown] = useState<readonly BotItem[] | null>(null)
  if (items !== null && items !== shown) {
    setShown(items)
  }
  const count = shown?.length ?? 0
  const first = shown?.[0]
  return (
    <Dialog open={items !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="confirm" initialFocus="cancel">
        <DialogHeader>
          <DialogTitle>
            {count === 1 && first
              ? t('bots.items.delete.titleOne', 'Delete “{{title}}”?', { title: first.title })
              : t('bots.items.delete.titleMany', 'Delete {{count}} closed items?', { count })}
          </DialogTitle>
          <DialogDescription>
            {count === 1 && first
              ? t(
                  'bots.items.delete.descriptionOne',
                  "This permanently deletes {{number}} and its activity. This can't be undone.",
                  { number: formatBotItemNumber(first.number) }
                )
              : t(
                  'bots.items.delete.descriptionMany',
                  "This permanently deletes {{count}} closed items and their activity. This can't be undone.",
                  { count }
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogCancel disabled={deleting} onClick={onClose}>
            {t('bots.items.delete.cancel', 'Cancel')}
          </DialogCancel>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={deleting || !items}
            onClick={() => items && void onConfirm(items)}
          >
            {t('bots.items.delete.confirm', 'Delete permanently')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

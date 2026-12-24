import React, { useEffect, useRef, useState } from 'react'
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
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import { formatBotItemNumber, type BotItem } from '../../../../../shared/bots/bot-items'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { botErrorMessage } from '../bot-presentation'
import { moveBotItemAcrossHosts } from './bot-item-cross-host-move'

export function BotItemCrossHostMoveDialog({
  open,
  onOpenChange,
  sourceBot,
  sourceHostLabel,
  targetBot,
  targetHostLabel,
  item,
  onMoved
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  sourceBot: Bot
  sourceHostLabel: string
  targetBot: Bot | null
  targetHostLabel: string
  item: BotItem
  onMoved?: (created: { bot: Bot; item: BotItem }) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [moving, setMoving] = useState(false)
  const requestIdRef = useRef<string | null>(null)

  useEffect(() => {
    requestIdRef.current = null
  }, [open, targetBot?.id, item.uid])

  const handleConfirm = async (): Promise<void> => {
    if (!targetBot || moving) {
      return
    }
    setMoving(true)
    await (async () => {
      if (requestIdRef.current === null) {
        requestIdRef.current = createNonSecureContextUuid()
      }
      const created = await moveBotItemAcrossHosts({
        sourceBot,
        sourceHostLabel,
        targetBot,
        targetHostLabel,
        item,
        requestId: requestIdRef.current
      })
      toast.success(
        t('botTasks.move.success', 'Moved to {{bot}} on {{host}} ({{number}}).', {
          bot: targetBot.name,
          host: targetHostLabel,
          number: formatBotItemNumber(created.item.number)
        })
      )
      onOpenChange(false)
      onMoved?.({ bot: targetBot, item: created.item })
    })()
      .catch((error: unknown) => {
        toast.error(botErrorMessage(error))
      })
      .finally(() => setMoving(false))
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !moving && onOpenChange(next)}>
      <DialogContent className="sm:max-w-[440px]" busy={moving}>
        <DialogHeader>
          <DialogTitle>
            {t('botTasks.move.title', 'Move to {{host}}?', { host: targetHostLabel })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'botTasks.move.confirmLine',
              'Move {{number}} to {{bot}} on {{host}}? Creates a new task there and cancels this one.',
              {
                number: formatBotItemNumber(item.number),
                bot: targetBot?.name ?? '',
                host: targetHostLabel
              }
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-4">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={moving}
          >
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={!targetBot || moving}
          >
            {moving
              ? t('botTasks.move.moving', 'Moving…')
              : t('botTasks.move.confirm', 'Move task')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

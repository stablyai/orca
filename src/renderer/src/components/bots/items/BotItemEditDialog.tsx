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
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import { BOT_ITEM_LIMITS, type BotItem } from '../../../../../shared/bots/bot-items'
import { botErrorMessage } from '../bot-presentation'
import { useBotItemOffline } from './bot-item-offline-context'
import { editBotItem } from './bot-item-owner-writes'
import { rereadBotItemView } from './use-bot-item-view'

export function BotItemEditDialog({
  open,
  onOpenChange,
  bot,
  item
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  bot: Bot
  item: BotItem
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotItemOffline()
  const [title, setTitle] = useState(item.title)
  const [description, setDescription] = useState(item.description ?? '')
  const [doneMeans, setDoneMeans] = useState(item.doneMeans ?? '')
  const [baseItem, setBaseItem] = useState(item)
  const [saving, setSaving] = useState(false)
  const initializedRef = useRef<string | null>(null)

  useEffect(() => {
    if (!open) {
      initializedRef.current = null
      return
    }
    if (initializedRef.current === item.uid) {
      return
    }
    initializedRef.current = item.uid
    setBaseItem(item)
    setTitle(item.title)
    setDescription(item.description ?? '')
    setDoneMeans(item.doneMeans ?? '')
  }, [open, item])

  const trimmedTitle = title.trim()
  const hasChanges =
    trimmedTitle !== baseItem.title ||
    description !== (baseItem.description ?? '') ||
    doneMeans !== (baseItem.doneMeans ?? '')

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!trimmedTitle || !hasChanges || saving || offline) {
      return
    }
    setSaving(true)
    try {
      await editBotItem(bot, baseItem.uid, {
        expectedVersion: baseItem.version,
        ...(trimmedTitle !== baseItem.title ? { title: trimmedTitle } : {}),
        ...(description !== (baseItem.description ?? '') ? { description } : {}),
        ...(doneMeans !== (baseItem.doneMeans ?? '') ? { doneMeans } : {})
      })
      rereadBotItemView(bot, baseItem.uid)
      onOpenChange(false)
    } catch (error: unknown) {
      toast.error(botErrorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent busy={saving} className="sm:max-w-[520px]">
        <form onSubmit={(e) => void handleSubmit(e)}>
          <DialogHeader>
            <DialogTitle>{t('botTasks.edit.title', 'Edit task')}</DialogTitle>
            <DialogDescription>
              {t('botTasks.edit.description', 'Update title, details, or acceptance criteria.')}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="bot-item-edit-title" className="text-xs font-medium text-foreground">
                {t('botTasks.field.title', 'Title')}
              </label>
              <Input
                id="bot-item-edit-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={BOT_ITEM_LIMITS.title}
                required
                autoFocus
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="bot-item-edit-description"
                className="text-xs font-medium text-foreground"
              >
                {t('botTasks.field.details', 'Details / instructions')}
              </label>
              <Textarea
                id="bot-item-edit-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={BOT_ITEM_LIMITS.description}
                rows={4}
                placeholder={t(
                  'botTasks.field.detailsPlaceholder',
                  'Context, links, or instructions for the bot…'
                )}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="bot-item-edit-done-means"
                className="text-xs font-medium text-foreground"
              >
                {t('bots.items.field.doneMeans', 'Done means')}
              </label>
              <Input
                id="bot-item-edit-done-means"
                value={doneMeans}
                onChange={(e) => setDoneMeans(e.target.value)}
                maxLength={BOT_ITEM_LIMITS.doneMeans}
                placeholder={t(
                  'botTasks.field.doneMeansPlaceholder',
                  'What needs to be true to mark this Done…'
                )}
              />
            </div>
          </div>
          <DialogFooter className="mt-5">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit" disabled={!trimmedTitle || !hasChanges || saving || offline}>
              {saving ? t('common.saving', 'Saving…') : t('common.save', 'Save changes')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

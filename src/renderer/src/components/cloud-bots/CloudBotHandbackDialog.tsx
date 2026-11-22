// Confirms a handback (DESIGN 4.4.5): the bot continues from the branch, so anything the person
// didn't push isn't part of what it works on.
import React from 'react'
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
import { workBranchName } from './cloud-bot-continue'

export function CloudBotHandbackDialog({
  open,
  onOpenChange,
  taskTitle,
  workRef,
  onConfirm
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  taskTitle: string
  workRef: string
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="confirm">
        <DialogHeader>
          <DialogTitle>
            {t('cloudBots.handback.title', 'Hand “{{task}}” back to the bot?', { task: taskTitle })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'cloudBots.handback.description',
              'Push your changes to {{branch}} first. The bot continues from that branch, without anything you haven’t pushed.',
              { branch: workBranchName(workRef) }
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t('cloudBots.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            autoFocus
            onClick={() => {
              onOpenChange(false)
              onConfirm()
            }}
          >
            {t('cloudBots.takeover.handback', 'Hand back')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

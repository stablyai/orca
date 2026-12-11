// Confirms a takeover (DESIGN 4.4.5): the bot is fenced off the branch first, and a taker who isn't
// the login holder works there on their own agent.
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

export function CloudBotTakeoverDialog({
  open,
  onOpenChange,
  taskTitle,
  holderName,
  provider,
  onConfirm
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  taskTitle: string
  /** The login holder's name when the taker isn't them. */
  holderName?: string
  /** "Claude" or "Codex": the holder's login. */
  provider: string
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="confirm">
        <DialogHeader>
          <DialogTitle>
            {t('cloudBots.takeover.confirmTitle', 'Take over “{{task}}”?', { task: taskTitle })}
          </DialogTitle>
          <DialogDescription>
            {holderName
              ? t(
                  'cloudBots.takeover.confirmHolder',
                  'The bot stops writing to this branch and pauses this task. {{holder}}’s {{provider}} login is removed from the workspace, so use your own agent there.',
                  { holder: holderName, provider }
                )
              : t(
                  'cloudBots.takeover.confirm',
                  'The bot stops writing to this branch and pauses this task until you hand it back.'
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
            {t('cloudBots.task.takeover', 'Take over')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import type { StructuredSessionBackgroundTasksView } from '#shared/agent-session/view/structured-session-background-tasks-view'
import type { StructuredSessionTaskStop } from '../tools/tasks/use-structured-session-task-stop'
import { queuedSwitchCommands } from './queued-switch-commands'

export type QueuedSwitchRecovery = {
  owner: string
  fence: number
  tasks: StructuredSessionBackgroundTasksView
  stop: StructuredSessionTaskStop
}

export function NativeChatQueuedSwitchCommands({
  recovery: { owner, fence, tasks, stop },
  onDelete
}: {
  recovery: QueuedSwitchRecovery
  onDelete: () => void
}) {
  const t = useTranslate()
  const commands = queuedSwitchCommands(tasks)
  if (!commands || stop.stoppingAll || stop.stoppingTaskIds.size > 0) {
    return null
  }
  // A different run, even under the same provider ID, needs a fresh confirmation.
  return (
    <Dialog key={JSON.stringify([owner, fence, commands])}>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="xs">
          {t('components.native-chat.queuedMessages.reviewCommands', 'Review tasks')}
        </Button>
      </DialogTrigger>
      <DialogContent size="confirm" initialFocus="cancel" scrollable>
        <DialogHeader>
          <DialogTitle>
            {t(
              'components.native-chat.queuedMessages.switchBlocked',
              'Waiting for background commands'
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'components.native-chat.queuedMessages.switchBlockedHint',
              'The message will send when these commands finish. Stopping them can shut down development servers or interrupt work.'
            )}
          </DialogDescription>
        </DialogHeader>
        <ul className="scrollbar-sleek max-h-48 space-y-1 overflow-y-auto rounded-md bg-muted p-2 font-mono text-xs text-foreground">
          {commands.map(({ providerId, label }) => (
            <li key={providerId} className="whitespace-pre-wrap wrap-anywhere">
              {label}
            </li>
          ))}
        </ul>
        <DialogFooter
          start={
            <DialogClose asChild>
              <Button type="button" variant="ghost" size="sm" onClick={onDelete}>
                {t('components.native-chat.queuedMessages.cancelSend', 'Cancel send')}
              </Button>
            </DialogClose>
          }
        >
          <DialogCancel>
            {t('components.native-chat.queuedMessages.keepWaiting', 'Keep waiting')}
          </DialogCancel>
          <DialogClose asChild>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => {
                // The host drains the original card once every blocker clears.
                for (const command of commands) {
                  stop.onStop(command.providerId)
                }
              }}
            >
              {t('components.native-chat.queuedMessages.stopAndSend', 'Stop tasks & send')}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

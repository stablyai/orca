import { useState } from 'react'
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
import { useTranslate } from '@/i18n/use-translate'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botErrorText } from '../core/bot-presentation'

const HOUR_MS = 3_600_000

/** A moment as `datetime-local` writes it, in this computer's zone. */
function localInputValue(at: number): string {
  const date = new Date(at - new Date(at).getTimezoneOffset() * 60_000)
  return date.toISOString().slice(0, 16)
}

/** Picks when the room's draft is sent. */
export function BotGroupScheduleDialog({
  group,
  threadId,
  onSchedule,
  onClose
}: {
  group: BotGroup
  threadId: string | undefined
  onSchedule: (dueAt: number) => Promise<void>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [when, setWhen] = useState(() => localInputValue(Date.now() + HOUR_MS))
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dueAt = new Date(when).getTime()
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    setSending(true)
    void onSchedule(dueAt)
      .then(onClose)
      .catch((failure: unknown) => setError(botErrorText(failure)))
      .finally(() => setSending(false))
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[420px]">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('bots.groups.schedule.new', 'Schedule a message')}</DialogTitle>
            <DialogDescription>
              {t(
                'bots.groups.schedule.description',
                'Sends to {{room}}. If Orca is closed then, it sends when Orca next opens.',
                { room: botGroupRoomLabel(group, threadId) }
              )}
            </DialogDescription>
          </DialogHeader>
          <label className="flex items-center gap-3 text-sm">
            <span className="shrink-0">{t('bots.groups.schedule.when', 'Send at')}</span>
            <Input
              type="datetime-local"
              value={when}
              onChange={(event) => setWhen(event.target.value)}
            />
          </label>
          <DialogFooter className="items-center">
            {error ? (
              <span className="mr-auto text-xs text-destructive" role="alert">
                {error}
              </span>
            ) : null}
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit" disabled={sending || !Number.isFinite(dueAt)}>
              {t('bots.groups.schedule.submit', 'Schedule')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

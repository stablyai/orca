import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { MonthCalendar } from '@/components/ui/month-calendar'
import { useTranslate } from '@/i18n/use-translate'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useNow } from '@/lib/window-activity/use-now'
import { finishCustomSnooze, useCustomSnoozeRequest } from './custom-snooze-request'
import { customSnoozeUntil, localTime } from '#shared/threads/thread-snooze-choices'
import { customSnoozeLabel, nextFullHour } from './snooze-presets'

/** Open while a snooze menu waits for a date and time. */
export function CustomSnoozeDialogHost(): React.JSX.Element | null {
  const request = useCustomSnoozeRequest((state) => state.request)
  return request ? <CustomSnoozeDialog title={request.title} /> : null
}

function CustomSnoozeDialog({ title }: { title: string }): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  // Follows the clock, so a dialog left open past midnight stops offering yesterday.
  const now = useNow(30_000)
  const today = new Date(now)
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const [initialDay] = useState(() => {
    const opened = new Date()
    return new Date(opened.getFullYear(), opened.getMonth(), opened.getDate() + 1)
  })
  const [day, setDay] = useState(initialDay)
  const [time, setTime] = useState('09:00')
  const dirty = day.toDateString() !== initialDay.toDateString() || time !== '09:00'
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => dirty)
  const until = customSnoozeUntil(day, time, now)
  return (
    <Dialog open onOpenChange={(open) => !open && finishCustomSnooze(null)}>
      <DialogContent
        size="confirm"
        scrollable
        data-unsaved-draft={dirty ? '' : undefined}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
        className="max-w-[min(320px,calc(100%-2rem))] sm:max-w-[320px]"
      >
        <DialogHeader>
          <DialogTitle>{t('threads.snooze.until', 'Snooze until')}</DialogTitle>
          <DialogDescription>
            <span className="block truncate">{title}</span>
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            const picked = customSnoozeUntil(day, time, Date.now())
            if (picked !== null) {
              finishCustomSnooze(picked)
            }
          }}
        >
          <MonthCalendar
            autoFocus
            compactOnShortScreens
            selected={day}
            today={today}
            min={midnight}
            onSelect={(picked) => {
              setDay(picked)
              // Today at a time that has passed would be a dead end, so offer the next full hour.
              const next = nextFullHour(new Date())
              if (
                next.toDateString() === picked.toDateString() &&
                customSnoozeUntil(picked, time, Date.now()) === null
              ) {
                setTime(localTime(next))
              }
            }}
          />
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={`${id}-time`}>{t('threads.snooze.time', 'Time')}</Label>
            <Input
              id={`${id}-time`}
              className="h-8 w-32"
              type="time"
              required
              value={time}
              onChange={(event) => setTime(event.target.value)}
            />
          </div>
          {/* The button says what will happen, so nothing else has to. */}
          <Button type="submit" size="sm" className="mt-1 w-full" disabled={until === null}>
            {until === null
              ? t('threads.snooze.pickLater', 'Pick a later time')
              : t('threads.snooze.untilTime', 'Snooze until {{time}}', {
                  time: customSnoozeLabel(until, now)
                })}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

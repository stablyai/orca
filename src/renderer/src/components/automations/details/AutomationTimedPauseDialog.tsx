import { useId, useState } from 'react'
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
import { isKnownTimeZone } from '../../../../../shared/automations/scheduling/automation-schedule-calendar'
import {
  automationWallClockInputValue,
  parseAutomationWallClockInput
} from '../../../../../shared/automations/scheduling/automation-wall-clock-input'

export function AutomationTimedPauseDialog({
  timezone,
  initialDeadline,
  onClose,
  onPauseUntil
}: {
  timezone: string
  initialDeadline?: number
  onClose: () => void
  onPauseUntil: (deadline: number) => Promise<string | null>
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const zone = isKnownTimeZone(timezone)
    ? timezone
    : Intl.DateTimeFormat().resolvedOptions().timeZone
  const [value, setValue] = useState(() =>
    automationWallClockInputValue(initialDeadline ?? Date.now() + 60 * 60 * 1000, zone)
  )
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (): Promise<void> => {
    if (pending) {
      return
    }
    const deadline = parseAutomationWallClockInput(value, zone)
    if (deadline === null || deadline <= Date.now()) {
      setError(
        t('automations.timedPause.invalidDate', 'Choose a valid date and time in the future.')
      )
      return
    }
    setPending(true)
    setError(null)
    try {
      const failure = await onPauseUntil(deadline)
      if (failure === null) {
        onClose()
      } else {
        setError(failure)
      }
    } catch {
      setError(t('automations.timedPause.saveFailed', 'Could not save the pause. Try again.'))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) {
          onClose()
        }
      }}
    >
      <DialogContent size="compact">
        <DialogHeader>
          <DialogTitle>{t('automations.timedPause.title', 'Pause automation until')}</DialogTitle>
          <DialogDescription>
            {t(
              'automations.timedPause.description',
              'The regular schedule will resume after this time. Skipped runs stay skipped.'
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <label className="text-sm font-medium" htmlFor={id}>
            {t('automations.timedPause.dateTime', 'Resume date and time')}
          </label>
          <Input
            className="mt-2"
            id={id}
            type="datetime-local"
            value={value}
            onChange={(event) => {
              setValue(event.target.value)
              setError(null)
            }}
            required
            disabled={pending}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${id}-zone${error ? ` ${id}-error` : ''}`}
          />
          <p id={`${id}-zone`} className="mt-2 text-sm text-muted-foreground">
            {zone}
          </p>
          {error ? (
            <p id={`${id}-error`} role="alert" className="mt-2 text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter className="mt-5">
            <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit" disabled={pending} aria-busy={pending || undefined}>
              {pending
                ? t('automations.timedPause.saving', 'Saving…')
                : t('automations.timedPause.action', 'Pause until…')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

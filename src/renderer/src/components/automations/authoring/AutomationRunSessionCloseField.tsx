import { useId } from 'react'
import type { AutomationRunSessionClose } from '../../../../../shared/automations/history/automation-run-session'
import { RUN_SESSION_CLOSE_CHOICES } from '../../../../../shared/automations/history/automation-run-session'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from '../automation-page-parts'
import type { AutomationDraft } from './AutomationEditorDialog'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatRunSessionMinutes } from '../run-session/run-session-close-format'

const DEFAULT_CHOICE = 'default'

type TimerKey = 'idleMinutes' | 'waitingMinutes'

type AutomationRunSessionCloseFieldProps = {
  draft: AutomationDraft
  pickerTriggerClassName: string
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
}

export function AutomationRunSessionCloseField({
  draft,
  pickerTriggerClassName,
  onDraftChange
}: AutomationRunSessionCloseFieldProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const keepId = useId()
  const close = draft.runSessionClose ?? {}
  const setClose = (next: AutomationRunSessionClose): void =>
    onDraftChange((current) => ({ ...current, runSessionClose: next }))
  const setTimer = (key: TimerKey, value: string): void => {
    const rest = { ...close }
    delete rest[key]
    setClose(value === DEFAULT_CHOICE ? rest : { ...rest, [key]: Number(value) })
  }
  const timerSelect = (key: TimerKey, label: string): React.JSX.Element => {
    const saved = close[key]
    // Keep a value set elsewhere (CLI) selectable rather than showing a blank trigger.
    const choices: readonly number[] =
      saved === undefined || RUN_SESSION_CLOSE_CHOICES.some((choice) => choice === saved)
        ? RUN_SESSION_CLOSE_CHOICES
        : [saved, ...RUN_SESSION_CLOSE_CHOICES]
    return (
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-xs text-muted-foreground">{label}</span>
        <Select
          value={saved === undefined ? DEFAULT_CHOICE : String(saved)}
          onValueChange={(value) => setTimer(key, value)}
        >
          <SelectTrigger className={`w-full ${pickerTriggerClassName}`} aria-label={label}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" side="bottom" align="start" sideOffset={4}>
            <SelectItem value={DEFAULT_CHOICE}>
              {t('auto.components.automations.runSession.settingsDefault', 'Settings default')}
            </SelectItem>
            {choices.map((choice) => (
              <SelectItem key={choice} value={String(choice)}>
                {formatRunSessionMinutes(choice, t, intlLocale)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    )
  }
  return (
    <Field
      labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
      label={t('auto.components.automations.runSession.fieldLabel', 'Close run session')}
    >
      <div className="flex flex-col gap-3">
        <div className="flex gap-2">
          {timerSelect(
            'idleMinutes',
            t('auto.components.automations.runSession.idleLabel', 'After idle')
          )}
          {timerSelect(
            'waitingMinutes',
            t('auto.components.automations.runSession.waitingLabel', 'After waiting for you')
          )}
        </div>
        <div className="flex items-start gap-2">
          <Checkbox
            id={keepId}
            checked={close.keepPreviousRunSession === true}
            onCheckedChange={(checked) => {
              const { keepPreviousRunSession: _dropped, ...rest } = close
              setClose(checked === true ? { ...rest, keepPreviousRunSession: true } : rest)
            }}
          />
          <Label htmlFor={keepId} variant="control">
            {t(
              'auto.components.automations.runSession.keepPrevious',
              'Keep the previous run’s terminal or chat when a new run starts'
            )}
          </Label>
        </div>
        <p className="text-xs text-muted-foreground">
          {close.keepPreviousRunSession
            ? t(
                'auto.components.automations.runSession.keepPreviousHint',
                'Earlier runs’ sessions stay open until their idle or waiting time runs out.'
              )
            : t(
                'auto.components.automations.runSession.closePreviousHint',
                'Each new run first closes earlier finished runs’ sessions that are idle or waiting for you and that no one is viewing.'
              )}
        </p>
      </div>
    </Field>
  )
}

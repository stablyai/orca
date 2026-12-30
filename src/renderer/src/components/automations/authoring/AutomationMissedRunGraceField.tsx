import { Info } from 'lucide-react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from '../automation-page-parts'
import type { AutomationDraft } from './AutomationEditorDialog'
import { formatGrace } from '../details/AutomationDetail'
import { useTranslate } from '@/i18n/use-translate'

const GRACE_PRESETS = [0, 30, 60, 180, 720, 1440, 2880]

type AutomationMissedRunGraceFieldProps = {
  draft: AutomationDraft
  disabled: boolean
  pickerTriggerClassName: string
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
}

export function AutomationMissedRunGraceField({
  draft,
  disabled,
  pickerTriggerClassName,
  onDraftChange
}: AutomationMissedRunGraceFieldProps): React.JSX.Element {
  const t = useTranslate()
  const graceLabels: Record<number, string> = {
    0: t('auto.components.automations.AutomationMissedRunGraceField.529dc6c0b7', 'No grace'),
    30: t('auto.components.automations.AutomationMissedRunGraceField.e5ad263ae5', '30 minutes'),
    60: t('auto.components.automations.AutomationMissedRunGraceField.521f77cd58', '1 hour'),
    180: t('auto.components.automations.AutomationMissedRunGraceField.2dc9ee84d0', '3 hours'),
    720: t('auto.components.automations.AutomationMissedRunGraceField.ba50e2a230', '12 hours'),
    1440: t('auto.components.automations.AutomationMissedRunGraceField.adbab51feb', '24 hours'),
    2880: t('auto.components.automations.AutomationMissedRunGraceField.0f4459e91d', '48 hours')
  }
  // A CLI-saved value outside the presets would otherwise leave the trigger blank.
  const saved = draft.missedRunGraceMinutes.trim() === '' ? 0 : Number(draft.missedRunGraceMinutes)
  const graceOptions = [...GRACE_PRESETS]
  if (Number.isInteger(saved) && saved >= 0 && !graceOptions.includes(saved)) {
    graceOptions.push(saved)
    graceOptions.sort((a, b) => a - b)
  }
  return (
    <Field
      labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
      label={
        <span className="inline-flex items-center gap-1">
          {t('auto.components.automations.AutomationMissedRunGraceField.fc089e5fde', 'Grace')}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t(
                  'auto.components.automations.AutomationMissedRunGraceField.3df53d554a',
                  'Missed-run grace help'
                )}
                className="rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <Info className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6} className="max-w-72">
              {t(
                'auto.components.automations.AutomationMissedRunGraceField.3d70c185c8',
                'If Orca or the execution host was unavailable at the scheduled time, Orca runs one missed occurrence when it becomes available within this window. Older missed runs are skipped.'
              )}
            </TooltipContent>
          </Tooltip>
        </span>
      }
    >
      <Select
        value={draft.missedRunGraceMinutes}
        disabled={disabled}
        onValueChange={(missedRunGraceMinutes) =>
          onDraftChange((current) => ({ ...current, missedRunGraceMinutes }))
        }
      >
        <SelectTrigger
          className={`w-full ${pickerTriggerClassName}`}
          aria-label={t(
            'auto.components.automations.AutomationMissedRunGraceField.fc089e5fde',
            'Grace'
          )}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" side="bottom" align="start" sideOffset={4}>
          {graceOptions.map((minutes) => (
            <SelectItem key={minutes} value={String(minutes)}>
              {graceLabels[minutes] ?? formatGrace(minutes, t)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}

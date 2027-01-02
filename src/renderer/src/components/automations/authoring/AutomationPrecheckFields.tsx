import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from '../automation-page-parts'
import type { AutomationDraft } from './AutomationEditorDialog'
import { MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS } from '#shared/automations/launch/automation-precheck'
import { useTranslate } from '@/i18n/use-translate'

const PRECHECK_TIMEOUT_PRESETS = [30, 60, 120, 300, 600]

type AutomationPrecheckFieldsProps = {
  draft: AutomationDraft
  disabled: boolean
  pickerTriggerClassName: string
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
}

export function AutomationPrecheckFields({
  draft,
  disabled,
  pickerTriggerClassName,
  onDraftChange
}: AutomationPrecheckFieldsProps): React.JSX.Element {
  const t = useTranslate()
  const precheckLabel = t(
    'auto.components.automations.AutomationPrecheckFields.c2a762a180',
    'Precheck'
  )
  const timeoutLabels: Record<number, string> = {
    30: t('auto.components.automations.AutomationPrecheckFields.51e28cdad9', '30 sec'),
    60: t('auto.components.automations.AutomationPrecheckFields.c820119736', '1 min'),
    120: t('auto.components.automations.AutomationPrecheckFields.d84d3765fd', '2 min'),
    300: t('auto.components.automations.AutomationPrecheckFields.bf49585b3c', '5 min'),
    600: t('auto.components.automations.AutomationPrecheckFields.d2a2ac89ac', '10 min')
  }
  const formatSavedTimeout = (seconds: number): string =>
    seconds % 60 === 0
      ? t('auto.components.automations.AutomationPrecheckFields.timeoutMinutes', '{{count}} min', {
          count: seconds / 60
        })
      : t('auto.components.automations.AutomationPrecheckFields.timeoutSeconds', '{{count}} sec', {
          count: seconds
        })
  // A CLI-saved value outside the presets would otherwise leave the trigger blank.
  const saved =
    draft.precheckTimeoutSeconds.trim() === '' ? 0 : Number(draft.precheckTimeoutSeconds)
  const timeoutOptions = [...PRECHECK_TIMEOUT_PRESETS]
  if (
    Number.isInteger(saved) &&
    saved >= 1 &&
    saved <= MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS &&
    !timeoutOptions.includes(saved)
  ) {
    timeoutOptions.push(saved)
    timeoutOptions.sort((a, b) => a - b)
  }
  return (
    <Field
      label={
        <span className="flex items-center justify-between gap-2">
          <span className={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}>{precheckLabel}</span>
          <span className="flex shrink-0 items-center gap-2">
            <span>
              {t('auto.components.automations.AutomationPrecheckFields.bb2dfb3629', 'Timeout')}
            </span>
            <Select
              value={draft.precheckTimeoutSeconds}
              disabled={disabled}
              onValueChange={(precheckTimeoutSeconds) =>
                onDraftChange((current) => ({ ...current, precheckTimeoutSeconds }))
              }
            >
              <SelectTrigger
                aria-label={t(
                  'auto.components.automations.AutomationPrecheckFields.bb2dfb3629',
                  'Timeout'
                )}
                size="sm"
                className={`h-7 w-auto shrink-0 px-2 ${pickerTriggerClassName}`}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" side="bottom" align="end" sideOffset={4}>
                {timeoutOptions.map((seconds) => (
                  <SelectItem key={seconds} value={String(seconds)}>
                    {timeoutLabels[seconds] ?? formatSavedTimeout(seconds)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </span>
        </span>
      }
    >
      <textarea
        value={draft.precheckCommand}
        disabled={disabled}
        aria-label={precheckLabel}
        placeholder={t(
          'auto.components.automations.AutomationPrecheckFields.99a577306c',
          "gh pr list --json number -q '.[0].number'"
        )}
        onChange={(event) =>
          onDraftChange((current) => ({
            ...current,
            precheckCommand: event.target.value
          }))
        }
        className="min-h-[56px] w-full resize-none rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30"
      />
    </Field>
  )
}

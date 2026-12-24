import { Info } from 'lucide-react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from '../automation-page-parts'
import type { AutomationDraft } from './AutomationEditorDialog'
import { useTranslate } from '@/i18n/use-translate'

type AutomationScheduleSpreadFieldProps = {
  draft: AutomationDraft
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
}

export function AutomationScheduleSpreadField({
  draft,
  onDraftChange
}: AutomationScheduleSpreadFieldProps): React.JSX.Element {
  const t = useTranslate()
  const label = t('automations.scheduleSpread.label', 'Schedule spread')
  return (
    <Field
      labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
      label={
        <span className="inline-flex items-center gap-1">
          {label}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t('automations.scheduleSpread.helpLabel', 'Schedule spread help')}
                className="rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <Info className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6} className="max-w-72">
              {t(
                'automations.scheduleSpread.help',
                'Orca spreads hourly and daily runs up to 3 minutes past their scheduled time so many automations do not start at once. Choose On time to start on the first scheduler check at or after the scheduled time instead; a busy host can still delay the run.'
              )}
            </TooltipContent>
          </Tooltip>
        </span>
      }
    >
      <ToggleGroup
        type="single"
        aria-label={label}
        spacing={1}
        value={draft.skipScheduleSpread ? 'on-time' : 'spread'}
        onValueChange={(value) => {
          if (!value) {
            return
          }
          onDraftChange((current) => ({ ...current, skipScheduleSpread: value === 'on-time' }))
        }}
        size="sm"
        variant="segmented-card"
      >
        <ToggleGroupItem value="spread">
          {t('automations.scheduleSpread.spread', 'Spread (default)')}
        </ToggleGroupItem>
        <ToggleGroupItem value="on-time">
          {t('automations.scheduleSpread.onTime', 'On time')}
        </ToggleGroupItem>
      </ToggleGroup>
    </Field>
  )
}

// The "when" half of a schedule: the automations' cadence presets with their day and time
// controls, a custom cron, the IANA zone the rule is read on, and how runs map to conversations.
import React, { useId, useMemo } from 'react'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { getUiWeekdayNames } from '@/i18n/weekday-names'
import { Field } from '../automations/automation-page-parts'
import { AutomationTimeField } from '../automations/authoring/AutomationTimeField'
import {
  AUTOMATION_SCHEDULE_PRESET_OPTIONS,
  getAutomationSchedulePresetLabel
} from '../automations/authoring/AutomationSchedulePicker'
import { cronOfDraft, type CloudBotScheduleDraft } from './cloud-bot-schedule-draft'

const CONTROL = 'w-full min-w-0 border-input bg-input/30 shadow-xs dark:bg-input/30'
const WEEKDAYS = ['0', '1', '2', '3', '4', '5', '6'] as const

/** Every zone this runtime knows, for the zone field's suggestions; empty where Intl can't list them. */
function knownTimeZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    return []
  }
}

export function CloudBotScheduleWhenFields({
  draft,
  onChange
}: {
  draft: CloudBotScheduleDraft
  onChange: (patch: Partial<CloudBotScheduleDraft>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const zonesId = useId()
  const zones = useMemo(() => knownTimeZones(), [])
  const weekdayNames = getUiWeekdayNames(locale)
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('cloudBots.schedules.repeat', 'Repeats')}>
          <Select
            value={draft.preset}
            onValueChange={(value) => {
              const preset = AUTOMATION_SCHEDULE_PRESET_OPTIONS.find(([option]) => option === value)
              if (preset) {
                // Switching to custom starts from the rule the preset made, so it's an edit, not a blank.
                onChange(
                  preset[0] === 'custom' && draft.preset !== 'custom'
                    ? { preset: 'custom', customCron: cronOfDraft(draft) }
                    : { preset: preset[0] }
                )
              }
            }}
          >
            <SelectTrigger className={CONTROL}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {AUTOMATION_SCHEDULE_PRESET_OPTIONS.map((option) => (
                <SelectItem key={option[0]} value={option[0]}>
                  {getAutomationSchedulePresetLabel(option, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {draft.preset === 'weekly' ? (
          <Field label={t('cloudBots.schedules.day', 'Day')}>
            <Select value={draft.dayOfWeek} onValueChange={(dayOfWeek) => onChange({ dayOfWeek })}>
              <SelectTrigger className={CONTROL}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {WEEKDAYS.map((value) => (
                  <SelectItem key={value} value={value}>
                    {weekdayNames[Number(value)]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        ) : null}
        {draft.preset === 'custom' ? null : (
          <Field
            label={
              draft.preset === 'hourly'
                ? t('cloudBots.schedules.minute', 'Minute')
                : t('cloudBots.schedules.time', 'Time')
            }
          >
            <AutomationTimeField
              time={draft.time}
              mode={draft.preset === 'hourly' ? 'minute' : 'time'}
              onTimeChange={(time) => onChange({ time })}
            />
          </Field>
        )}
      </div>
      {draft.preset === 'custom' ? (
        <Field label={t('cloudBots.schedules.cron', 'Cron rule (minute hour day month weekday)')}>
          <Input
            value={draft.customCron}
            spellCheck={false}
            className="font-mono"
            placeholder="0 9 * * 1-5"
            onChange={(event) => onChange({ customCron: event.target.value })}
          />
        </Field>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('cloudBots.schedules.zone', 'Time zone')}>
          <Input
            value={draft.timezone}
            list={zonesId}
            spellCheck={false}
            onChange={(event) => onChange({ timezone: event.target.value.trim() })}
          />
          <datalist id={zonesId}>
            {zones.map((zone) => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
        </Field>
        <Field label={t('cloudBots.schedules.conversation', 'Each run')}>
          <Select
            value={draft.conversationMode}
            onValueChange={(value) =>
              onChange({ conversationMode: value === 'single' ? 'single' : 'new' })
            }
          >
            <SelectTrigger className={CONTROL}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="new">
                {t('cloudBots.schedules.modeNew', 'Starts a new conversation')}
              </SelectItem>
              <SelectItem value="single">
                {t('cloudBots.schedules.modeSingle', 'Continues one conversation')}
              </SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </div>
    </>
  )
}

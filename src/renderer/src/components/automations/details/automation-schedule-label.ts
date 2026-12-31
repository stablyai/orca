import { isKnownTimeZone } from '#shared/automations/scheduling/automation-schedule-calendar'
import {
  describeAutomationSchedule,
  formatAutomationScheduleTime,
  type AutomationScheduleDescriptor
} from '../../../../../shared/automations/scheduling/automation-schedules'
import { systemHourCycle, translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getUiWeekdayNames } from '@/i18n/weekday-names'

/** Translate whole schedule sentences for locale grammar; the shared English formatter also serves the CLI. */
export function formatUiAutomationScheduleDescriptor(
  descriptor: AutomationScheduleDescriptor,
  t: Translate = translate,
  intlLocale?: string
): string {
  if (descriptor.kind === 'invalid') {
    return t('auto.components.automations.automation.schedule.label.086a5a9fe2', 'Invalid schedule')
  }
  if (descriptor.kind === 'custom') {
    return descriptor.expression
  }
  if (descriptor.kind === 'hourly') {
    return t(
      'auto.components.automations.automation.schedule.label.a95afb7483',
      'Hourly at :{{minute}}',
      { minute: String(descriptor.minute).padStart(2, '0') }
    )
  }
  const time = formatAutomationScheduleTime(descriptor.hour, descriptor.minute, systemHourCycle)
  if (descriptor.kind === 'daily') {
    return t(
      'auto.components.automations.automation.schedule.label.280ccd2701',
      'Daily at {{time}}',
      { time }
    )
  }
  if (descriptor.kind === 'weekdays') {
    return t(
      'auto.components.automations.automation.schedule.label.3f1422adc1',
      'Weekdays at {{time}}',
      { time }
    )
  }
  return t(
    'auto.components.automations.automation.schedule.label.cc71e252ba',
    '{{day}}s at {{time}}',
    { day: getUiWeekdayNames(intlLocale)[descriptor.dayOfWeek], time }
  )
}

/** Convenience wrapper for callers that hold the raw cron/RRULE expression. */
export function formatUiAutomationSchedule(
  scheduleExpression: string,
  t?: Translate,
  intlLocale?: string
): string {
  return formatUiAutomationScheduleDescriptor(
    describeAutomationSchedule(scheduleExpression),
    t,
    intlLocale
  )
}

/** The same name for `UTC` and `Etc/UTC`, or `Asia/Calcutta` and `Asia/Kolkata`. */
function canonicalTimeZone(timeZone?: string): string {
  return Intl.DateTimeFormat(undefined, { timeZone }).resolvedOptions().timeZone
}

/** Times in a zone the owner named say so, unless this computer is in it. A zone it does not know, as an
 *  automation from a shared bot can have, runs on its own clock. */
export function withOtherTimeZone(label: string, namedZone: string | undefined): string {
  return !namedZone ||
    !isKnownTimeZone(namedZone) ||
    canonicalTimeZone(namedZone) === canonicalTimeZone()
    ? label
    : `${label} · ${namedZone}`
}

import {
  describeAutomationSchedule,
  formatAutomationScheduleTime,
  type AutomationScheduleDescriptor
} from '../../../../../shared/automations/scheduling/automation-schedules'
import { getIntlLocale, translate } from '@/i18n/i18n'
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
  if (descriptor.kind === 'minutes') {
    return t('automations.schedule.everyMinutes', 'Every {{minutes}} minutes', {
      minutes: descriptor.every
    })
  }
  if (descriptor.kind === 'hours') {
    return t('automations.schedule.everyHours', 'Every {{hours}} hours', {
      hours: descriptor.every
    })
  }
  if (descriptor.kind === 'hourly') {
    return t(
      'auto.components.automations.automation.schedule.label.a95afb7483',
      'Hourly at :{{minute}}',
      { minute: String(descriptor.minute).padStart(2, '0') }
    )
  }
  const time = formatAutomationScheduleTime(descriptor.hour, descriptor.minute)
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
  if (descriptor.kind === 'monthly') {
    return t('automations.schedule.monthly', 'Monthly on day {{day}} at {{time}}', {
      day: descriptor.dayOfMonth,
      time
    })
  }
  if (descriptor.kind === 'days') {
    const names = getUiWeekdayNames(intlLocale, 'short')
    return t('automations.schedule.days', '{{days}} at {{time}}', {
      // CJK unit lists have no separator, so a narrow conjunction: "Mon, Wed", "周一、周三".
      days: new Intl.ListFormat(intlLocale ?? getIntlLocale(), {
        type: 'conjunction',
        style: 'narrow'
      }).format(descriptor.daysOfWeek.map((day) => names[day])),
      time
    })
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

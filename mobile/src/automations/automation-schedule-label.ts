import {
  describeAutomationSchedule,
  type AutomationScheduleDescriptor
} from '../../../src/shared/automations/scheduling/automation-schedules'
import { hasAutomationSchedule } from '../../../src/shared/automation-event-triggers'
import { formatList } from '../i18n/list-format'
import type { Translate } from '../i18n/mobile-i18n'
import type { MobileAutomation } from './automation-reply-schema'

function weekdayName(day: number, locale: string, weekday: 'long' | 'short'): string {
  return new Intl.DateTimeFormat(locale, { weekday, timeZone: 'UTC' }).format(
    new Date(Date.UTC(2024, 0, 7 + day))
  )
}

// Translate whole sentences; the shared English formatter also serves the CLI.
export function formatAutomationScheduleDescriptor(
  descriptor: AutomationScheduleDescriptor,
  t: Translate,
  locale: string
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
  const time = new Intl.DateTimeFormat(locale, {
    hour: 'numeric',
    minute: '2-digit'
  }).format(new Date(2024, 0, 1, descriptor.hour, descriptor.minute))
  if (descriptor.kind === 'daily') {
    return t('auto.components.automations.automation.schedule.label.280ccd2701', 'Daily {{time}}', {
      time
    })
  }
  if (descriptor.kind === 'weekdays') {
    return t(
      'auto.components.automations.automation.schedule.label.3f1422adc1',
      'Weekdays {{time}}',
      { time }
    )
  }
  if (descriptor.kind === 'monthly') {
    return t('automations.schedule.monthly', 'Monthly on day {{day}}, {{time}}', {
      day: descriptor.dayOfMonth,
      time
    })
  }
  if (descriptor.kind === 'days') {
    const names = descriptor.daysOfWeek.map((day) => weekdayName(day, locale, 'short'))
    return t('automations.schedule.days', '{{days}} {{time}}', {
      // CJK unit lists have no separator, so a narrow conjunction: "Mon, Wed", "周一、周三".
      days: formatList(t, names, locale, { type: 'conjunction', style: 'narrow' }),
      time
    })
  }
  return t(
    'auto.components.automations.automation.schedule.label.cc71e252ba',
    '{{day}}s {{time}}',
    { day: weekdayName(descriptor.dayOfWeek, locale, 'long'), time }
  )
}

export function formatAutomationSchedule(
  scheduleExpression: string,
  t: Translate,
  locale: string
): string {
  return formatAutomationScheduleDescriptor(
    describeAutomationSchedule(scheduleExpression),
    t,
    locale
  )
}

/** The schedule, with its time zone only when it isn't the phone's. */
export function automationScheduleText(
  automation: Pick<MobileAutomation, 'rrule' | 'dtstart' | 'timezone' | 'once'>,
  t: Translate,
  locale: string
): string {
  // A wait or an events-only automation keeps a schedule no Orca reaches; it isn't its cadence.
  if (!hasAutomationSchedule(automation)) {
    return automation.once
      ? t('automations.mobile.once', 'Once')
      : t('automations.botTarget.noSchedule', 'Only on events')
  }
  const schedule = formatAutomationSchedule(automation.rrule, t, locale)
  return automation.timezone === Intl.DateTimeFormat().resolvedOptions().timeZone
    ? schedule
    : `${schedule} · ${automation.timezone}`
}

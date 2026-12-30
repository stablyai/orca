import {
  describeAutomationSchedule,
  type AutomationScheduleDescriptor
} from '../../../src/shared/automations/scheduling/automation-schedules'
import { hasAutomationSchedule } from '../../../src/shared/automation-event-triggers'
import type { Translate } from '../i18n/mobile-i18n'
import type { MobileAutomation } from './automation-reply-schema'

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
  return t(
    'auto.components.automations.automation.schedule.label.cc71e252ba',
    '{{day}}s {{time}}',
    {
      day: new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(
        new Date(Date.UTC(2024, 0, 7 + descriptor.dayOfWeek))
      ),
      time
    }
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

type ScheduledAutomation = Pick<MobileAutomation, 'rrule' | 'dtstart' | 'timezone' | 'once'>

/** The schedule, with its time zone only when it isn't the phone's. */
export function automationScheduleText(
  automation: ScheduledAutomation,
  t: Translate,
  locale: string
): string {
  const cadence = automationCadenceText(automation, t, locale)
  const zone = automationOtherTimeZone(automation)
  return zone ? `${cadence} · ${zone}` : cadence
}

/** The zone its times are in, when that is not this phone's. */
export function automationOtherTimeZone(automation: ScheduledAutomation): string | undefined {
  return hasAutomationSchedule(automation) &&
    automation.timezone !== Intl.DateTimeFormat().resolvedOptions().timeZone
    ? automation.timezone
    : undefined
}

export function automationCadenceText(
  automation: ScheduledAutomation,
  t: Translate,
  locale: string
): string {
  // A wait or an events-only automation keeps a schedule no Orca reaches; it isn't its cadence.
  if (!hasAutomationSchedule(automation)) {
    return automation.once
      ? t('automations.mobile.once', 'Once')
      : t('automations.botTarget.noSchedule', 'Only on events')
  }
  return formatAutomationSchedule(automation.rrule, t, locale)
}

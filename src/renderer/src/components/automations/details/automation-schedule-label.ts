import {
  describeAutomationSchedule,
  formatAutomationScheduleTime,
  type AutomationScheduleDescriptor
} from '../../../../../shared/automations/scheduling/automation-schedules'
import { translate } from '@/i18n/i18n'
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
    if (descriptor.expression) {
      return descriptor.expression
    }
    return t('auto.components.automations.automation.schedule.label.ba20c92073', 'Custom schedule')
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

/** A schedule that runs in another zone says which, so a foreign time never reads as local. */
export function withScheduleZone(label: string, timeZone: string | undefined): string {
  return timeZone && !sameAutomationTimeZone(timeZone, viewerTimeZone())
    ? `${label} · ${timeZone}`
    : label
}

/** This machine's clock, as the stored identifiers are compared against. */
export function viewerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

/**
 * Two identifiers mean one zone when they render the same wall clock across the year, so a
 * saved `Etc/UTC` reads as the viewer's own clock rather than a foreign zone. Identifier
 * canonicalization is engine-dependent (`resolvedOptions()` keeps `Etc/UTC` under bun while
 * Node folds it to `UTC`), so the zones themselves are compared at monthly samples: offset
 * and DST differences show up, and rules that only diverge mid-year (e.g. Morocco's Ramadan
 * offset shift against fixed-offset Algiers) are not collapsed. An identifier the platform
 * cannot resolve equals nothing but itself.
 */
export function sameAutomationTimeZone(a: string, b: string): boolean {
  if (a === b) {
    return true
  }
  const now = Date.now()
  const stepMs = 15 * 24 * 60 * 60 * 1000
  for (let i = 0; i < 24; i++) {
    const stamp = now + i * stepMs
    const wallA = wallClockInZone(a, stamp)
    const wallB = wallClockInZone(b, stamp)
    if (wallA === null || wallB === null || wallA !== wallB) {
      return false
    }
  }
  return true
}

/** The zone's wall clock for an instant, or null when the platform does not know the identifier. */
function wallClockInZone(timeZone: string, stamp: number): string | null {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    }).format(stamp)
  } catch {
    return null
  }
}

// A schedule's cron in words. The automations' presets (hourly, daily, weekdays, weekly) read as
// they do there; the common custom shapes (every N minutes or hours, several times a day, chosen
// weekdays, chosen days of the month) get a sentence; anything else stays the cron itself.
import type { Translate } from '@/i18n/use-translate'
import { getUiWeekdayNames } from '@/i18n/weekday-names'
import { parseCronExpression } from '../../../../shared/automations/scheduling/automation-schedule-parsing'
import {
  classifyAutomationCronSchedule,
  formatAutomationScheduleTime
} from '../../../../shared/automations/scheduling/automation-schedules'
import { formatUiAutomationSchedule } from '../automations/details/automation-schedule-label'

const sorted = (values: Set<number>): number[] => [...values].sort((a, b) => a - b)

const covers = (values: Set<number>, min: number, max: number): boolean =>
  values.size === max - min + 1

/** The step of a set that runs evenly from `min` across the whole range (0,15,30,45 -> 15), else null. */
function stepOf(values: Set<number>, min: number, max: number): number | null {
  const list = sorted(values)
  if (list.length < 2 || list[0] !== min) {
    return null
  }
  const step = list[1]! - list[0]!
  const even = list.every((value, index) => value === min + index * step)
  return step > 1 && even && list.at(-1)! + step > max ? step : null
}

function joinList(items: string[], locale: string): string {
  try {
    return new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(items)
  } catch {
    return items.join(', ')
  }
}

/** A sentence for a custom rule, or null when none reads truer than the cron. */
export function describeCustomCron(cron: string, t: Translate, locale: string): string | null {
  let rule
  try {
    rule = parseCronExpression(cron.trim())
  } catch {
    return null
  }
  if (!covers(rule.months, 1, 12) || (rule.dayOfMonthRestricted && rule.dayOfWeekRestricted)) {
    return null
  }
  const everyDay = !rule.dayOfMonthRestricted && !rule.dayOfWeekRestricted
  const allHours = covers(rule.hours, 0, 23)
  const minuteStep = stepOf(rule.minutes, 0, 59)
  if (everyDay && allHours && minuteStep) {
    return t('cloudBots.schedules.rule.everyMinutes', 'Every {{count}} minutes', {
      count: minuteStep
    })
  }
  if (rule.minutes.size !== 1) {
    return null
  }
  const minute = sorted(rule.minutes)[0]!
  const hourStep = stepOf(rule.hours, 0, 23)
  if (everyDay && hourStep) {
    return t('cloudBots.schedules.rule.everyHours', 'Every {{count}} hours at :{{minute}}', {
      count: hourStep,
      minute: String(minute).padStart(2, '0')
    })
  }
  if (rule.hours.size > 4) {
    return null
  }
  const times = joinList(
    sorted(rule.hours).map((hour) => formatAutomationScheduleTime(hour, minute)),
    locale
  )
  if (everyDay) {
    return t('cloudBots.schedules.rule.daily', 'Every day at {{times}}', { times })
  }
  if (rule.dayOfWeekRestricted) {
    const names = getUiWeekdayNames(locale)
    const days = joinList(
      sorted(rule.daysOfWeek).map((day) => names[day] ?? String(day)),
      locale
    )
    return t('cloudBots.schedules.rule.weekdays', 'Every {{days}} at {{times}}', { days, times })
  }
  if (rule.daysOfMonth.size > 6) {
    return null
  }
  const days = joinList(sorted(rule.daysOfMonth).map(String), locale)
  return rule.daysOfMonth.size === 1
    ? t('cloudBots.schedules.rule.monthDay', 'Day {{days}} of each month at {{times}}', {
        days,
        times
      })
    : t('cloudBots.schedules.rule.monthDays', 'Days {{days}} of each month at {{times}}', {
        days,
        times
      })
}

/** How a schedule's rule reads on its row and under the cron field. */
export function scheduleRuleText(cron: string, t: Translate, locale: string): string {
  const preset = classifyAutomationCronSchedule(cron).kind
  if (preset !== 'custom' && preset !== 'invalid') {
    return formatUiAutomationSchedule(cron, t, locale)
  }
  return describeCustomCron(cron, t, locale) ?? cron.trim()
}

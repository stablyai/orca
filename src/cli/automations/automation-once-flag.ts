// --once and --by: a bot automation that runs a single time, on its first event or at a deadline.
import type { AutomationOnce } from '../../shared/automation-once'
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import { hasImpossibleLeadingDate } from '../../shared/validation/calendar-date'
import { automationScheduleCalendar } from '#shared/automations/scheduling/automation-schedule-calendar'
import { RuntimeClientError } from '../runtime/connection/types'
import { getTimezoneFlags } from './automation-timezone-flag'

const TIME_WITHOUT_OFFSET = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?))?$/

/** A time without a UTC offset is on --timezone's clock, else on this computer's. */
function parseDeadline(raw: string, timezone: string | undefined): number {
  const [, date, time = '00:00'] = TIME_WITHOUT_OFFSET.exec(raw) ?? []
  if (!date) {
    return Date.parse(raw)
  }
  const wall = Date.parse(`${date}T${time.replace(/^\d:/, '0$&')}Z`)
  return Number.isNaN(wall) ? wall : automationScheduleCalendar(timezone).instantOf(wall)
}

/** The wait --once and --by ask for; undefined when neither is given. */
export function getOnceFlags(flags: Map<string, string | boolean>): AutomationOnce | undefined {
  const once = flags.get('once')
  const raw = getPresentNonBlankStringFlag(flags, 'by')
  if (raw === undefined) {
    return once === true ? {} : undefined
  }
  if (once !== true) {
    throw new RuntimeClientError('invalid_argument', '--by needs --once')
  }
  const by = hasImpossibleLeadingDate(raw)
    ? Number.NaN
    : parseDeadline(raw, getTimezoneFlags(flags).timezone)
  if (Number.isFinite(by) && by <= Date.now()) {
    throw new RuntimeClientError('invalid_argument', '--by must be a time in the future')
  }
  if (!Number.isFinite(by)) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--by must be a date and time, such as 2026-11-06T17:00:00-05:00'
    )
  }
  return { by }
}

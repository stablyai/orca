// --once and --by: a bot automation that runs a single time, on its first event or at a deadline.
// --until: when a repeating one ends, read as --by is.
import type { AutomationOnce } from '#shared/automation-once'
import type { Automation } from '#shared/automations/automation-definition'
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import { hasImpossibleLeadingDate } from '#shared/validation/calendar-date'
import { automationScheduleCalendar } from '#shared/automations/scheduling/automation-schedule-calendar'
import { RuntimeClientError } from '../runtime/connection/types'
import { getTimezoneFlags } from './automation-timezone-flag'

const TIME_WITHOUT_OFFSET = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?))?$/
// Comments such as `(EST)`, which Date.parse skips, and the hyphens in `6-Nov-2027` are not offsets.
const NOT_A_ZONE = /\(.*?\)|(?<=[a-z]{3}|(?:^|[^:.+\-\d])(?:\w+-)?\d+)-/gis
// What Date.parse reads as a zone: Z, UTC, GMT or a US zone, or a signed offset after the time.
const OWN_ZONE = /(?:^|[^a-z])(?:z|utc?|gmt|[ecmp][sd]t)(?![a-z])|:\d{1,2}.*[+-]\d/is
// Date.parse also skips this, along with any zone appended to it.
const UNCLOSED_COMMENT = /\([^)]*$/

/** A time without a UTC offset is on --timezone's clock, else on this computer's. */
function parseDeadline(raw: string, timezone: string | undefined): number {
  const [, date, time = '00:00'] = TIME_WITHOUT_OFFSET.exec(raw) ?? []
  const text = raw.replace(UNCLOSED_COMMENT, '')
  if (!date && (!timezone || OWN_ZONE.test(text.replace(NOT_A_ZONE, '')))) {
    return Date.parse(raw)
  }
  const wall = Date.parse(
    date
      ? `${date}T${time.replace(/^\d:/, '0$&')}Z`
      : // ISO text such as `2027-11T17:00` takes only the short form.
        `${text}${/\dT\d/i.test(text) ? 'Z' : ' UTC'}`
  )
  return Number.isNaN(wall) ? wall : automationScheduleCalendar(timezone).instantOf(wall)
}

type SavedAutomation = Pick<Automation, 'timezone' | 'timezoneExplicit' | 'once'>

/** The end --until names; null for an edit's `none`, which removes it. */
export function getUntilFlag(
  flags: Map<string, string | boolean>,
  saved?: SavedAutomation
): number | null | undefined {
  const raw = getPresentNonBlankStringFlag(flags, 'until')
  if (raw === undefined) {
    return undefined
  }
  if (flags.get('once') === true || saved?.once) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--until ends a repeating automation; one that runs once ends by itself, at its --by time'
    )
  }
  return saved && raw === 'none' ? null : futureTime(flags, '--until', raw, saved)
}

/** The wait --once and --by ask for; undefined when neither is given. */
export function getOnceFlags(
  flags: Map<string, string | boolean>,
  saved?: SavedAutomation
): AutomationOnce | undefined {
  const once = flags.get('once')
  const raw = getPresentNonBlankStringFlag(flags, 'by')
  if (raw === undefined) {
    return once === true ? {} : undefined
  }
  if (once !== true) {
    throw new RuntimeClientError('invalid_argument', '--by needs --once')
  }
  return { by: futureTime(flags, '--by', raw, saved) }
}

/** Without --timezone, an edit's time is on the clock its automation was given. */
function futureTime(
  flags: Map<string, string | boolean>,
  flag: '--by' | '--until',
  raw: string,
  saved: SavedAutomation | undefined
): number {
  const timezone =
    getTimezoneFlags(flags).timezone ?? (saved?.timezoneExplicit ? saved.timezone : undefined)
  const at = hasImpossibleLeadingDate(raw) ? Number.NaN : parseDeadline(raw, timezone)
  if (Number.isFinite(at) && at <= Date.now()) {
    throw new RuntimeClientError('invalid_argument', `${flag} must be a time in the future`)
  }
  if (!Number.isFinite(at)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `${flag} must be a date and time, such as 2026-11-06T17:00:00-05:00`
    )
  }
  return at
}

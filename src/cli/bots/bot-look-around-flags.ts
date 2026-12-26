import { getOptionalStringFlagAllowingEmpty } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  isKnownTimeZone,
  unknownTimeZoneMessage
} from '../../shared/automations/scheduling/automation-schedule-calendar'
import { TIDY_UP_TIME_PATTERN } from '../../shared/bots/soul-memory/bot-tidy-up'

type Flags = Map<string, string | boolean>

/** `30m`, `90m`, `1h` or `2h` as minutes; a bare number is refused because it reads as either unit. */
export function parseLookAroundInterval(value: string): number {
  const match = /^(\d+)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)$/i.exec(value.trim())
  if (!match) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Invalid --interval ${JSON.stringify(value)}; use minutes or hours like 30m, 90m or 2h.`
    )
  }
  const amount = Number(match[1])
  return match[2].toLowerCase().startsWith('h') ? amount * 60 : amount
}

function clockFlag(flags: Flags, name: 'from' | 'to'): string | undefined {
  const value = getOptionalStringFlagAllowingEmpty(flags, name)?.trim()
  if (value !== undefined && !TIDY_UP_TIME_PATTERN.test(value)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Invalid --${name} ${JSON.stringify(value)}; use a 24-hour time like 09:00.`
    )
  }
  return value
}

/** `--interval`, `--from` and `--to` as the custom schedule parts they name; the host checks them
 *  together with what is saved. */
export function getLookAroundCustomFlags(flags: Flags): {
  custom?: { intervalMinutes?: number; from?: string; to?: string }
} {
  // An empty value is refused by its parser, not read as the flag being absent.
  const interval = getOptionalStringFlagAllowingEmpty(flags, 'interval')
  const from = clockFlag(flags, 'from')
  const to = clockFlag(flags, 'to')
  if (interval === undefined && from === undefined && to === undefined) {
    return {}
  }
  return {
    custom: {
      ...(interval !== undefined ? { intervalMinutes: parseLookAroundInterval(interval) } : {}),
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {})
    }
  }
}

/** The zone the hours are read in. Never defaulted here: a bot's chat runs on its host, whose clock
 *  is not the owner's, so only a named zone is saved. */
export function getLookAroundTimeZoneFlag(flags: Flags): { timeZone?: string } {
  const timeZone = getOptionalStringFlagAllowingEmpty(flags, 'tz')?.trim()
  if (timeZone === undefined) {
    return {}
  }
  if (!isKnownTimeZone(timeZone)) {
    throw new RuntimeClientError('invalid_argument', unknownTimeZoneMessage(timeZone))
  }
  return { timeZone }
}

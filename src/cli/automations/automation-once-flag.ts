// --once and --by: a bot automation that runs a single time, on its first event or at a deadline.
import type { AutomationOnce } from '../../shared/automation-once'
import { HEARD_TOKEN_ERROR, parseHeardToken } from '../../shared/automation-wait-heard'
import { getOptionalStringFlag } from '../arguments/flags'
import { hasImpossibleLeadingDate } from '../../shared/validation/calendar-date'
import { RuntimeClientError } from '../runtime/connection/types'

/** The state --heard declares the caller already has; undefined without it. */
function getHeardFlag(flags: Map<string, string | boolean>): Pick<AutomationOnce, 'heard'> {
  if (!flags.has('heard')) {
    return {}
  }
  const heard = parseHeardToken(getOptionalStringFlag(flags, 'heard') ?? '')
  if (!heard) {
    throw new RuntimeClientError('invalid_argument', HEARD_TOKEN_ERROR)
  }
  return { heard }
}

/** The wait --once, --by and --heard ask for; undefined when none is given. */
export function getOnceFlags(flags: Map<string, string | boolean>): AutomationOnce | undefined {
  const once = flags.get('once')
  if (typeof once === 'string') {
    throw new RuntimeClientError('invalid_argument', '--once does not take a value')
  }
  const heard = getHeardFlag(flags)
  if (heard.heard && once !== true) {
    throw new RuntimeClientError('invalid_argument', '--heard needs --once')
  }
  const raw = getOptionalStringFlag(flags, 'by')
  if (raw === undefined) {
    return once === true ? heard : undefined
  }
  if (once !== true) {
    throw new RuntimeClientError('invalid_argument', '--by needs --once')
  }
  const by = hasImpossibleLeadingDate(raw) ? Number.NaN : Date.parse(raw)
  if (Number.isFinite(by) && by <= Date.now()) {
    throw new RuntimeClientError('invalid_argument', '--by must be a time in the future')
  }
  if (!Number.isFinite(by)) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--by must be a date and time, such as 2026-11-06T17:00:00-05:00'
    )
  }
  return { by, ...heard }
}

import { RuntimeClientError } from '../runtime/connection/types'

export function getSkipScheduleSpreadFlag(
  flags: Map<string, string | boolean>
): boolean | undefined {
  const skipFlag = flags.get('skip-schedule-spread')
  const spreadFlag = flags.get('spread-schedule')
  if (typeof skipFlag === 'string') {
    throw new RuntimeClientError('invalid_argument', '--skip-schedule-spread does not take a value')
  }
  if (typeof spreadFlag === 'string') {
    throw new RuntimeClientError('invalid_argument', '--spread-schedule does not take a value')
  }
  const skip = skipFlag === true
  const spread = spreadFlag === true
  if (skip && spread) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use either --skip-schedule-spread or --spread-schedule, not both.'
    )
  }
  if (skip) {
    return true
  }
  if (spread) {
    return false
  }
  return undefined
}


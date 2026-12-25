import { getOptionalStringFlagAllowingEmpty } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

export function readLaunchSpeed(flags: Map<string, string | boolean>) {
  const speed = getOptionalStringFlagAllowingEmpty(flags, 'speed')
  if (speed === undefined || speed === 'standard' || speed === 'fast') {
    return speed
  }
  throw new RuntimeClientError('invalid_argument', '--speed must be standard or fast.')
}

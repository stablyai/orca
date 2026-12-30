import { RuntimeClientError } from '../runtime/connection/types'

/** Omitted `--repeat` is a one-off; present but blank (an unset shell variable) must fail before the write. */
export function calendarCreateRepeat(
  flags: Map<string, string | boolean>
): string | undefined {
  if (!flags.has('repeat')) {
    return undefined
  }
  const value = flags.get('repeat')
  if (typeof value !== 'string' || value.trim() === '') {
    throw new RuntimeClientError('invalid_argument', 'Missing value for --repeat')
  }
  return value.trim()
}

import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'

const MAX_LAUNCH_OPTIONS = 32
const MAX_LAUNCH_OPTION_LENGTH = 256

/** Reads the options a launch command applies from untrusted input: bounded string and boolean
 *  values only. Paired phones show them; nothing runs them. */
export function readLaunchSessionOptions(
  value: unknown
): Readonly<Record<string, SessionOptionValue>> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined
  }
  const entries = Object.entries(value).filter(
    (entry): entry is [string, SessionOptionValue] =>
      entry[0].length <= MAX_LAUNCH_OPTION_LENGTH &&
      (typeof entry[1] === 'boolean' ||
        (typeof entry[1] === 'string' && entry[1].length <= MAX_LAUNCH_OPTION_LENGTH))
  )
  return entries.length > 0 && entries.length <= MAX_LAUNCH_OPTIONS
    ? Object.fromEntries(entries)
    : undefined
}

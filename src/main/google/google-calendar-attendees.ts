import { calendarAttendeeList } from '../../shared/google/calendar-attendee-list'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { GoogleToolError } from './google-api-client'

/** Each host argument must resolve to one mailbox. */
export function attendeeEmails(entries: string[]): string[] {
  return entries.map((entry) => {
    const addresses = calendarAttendeeList(entry)
    if (addresses?.length !== 1) {
      throw new GoogleToolError(
        `"${sliceAtCodeUnitLimit(entry, 80)}" must identify one attendee. Copy the email address from orca contacts find.`
      )
    }
    return addresses[0]!
  })
}

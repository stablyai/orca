import { firstAngleAddress, namesSeveralMailboxes } from '../../shared/google/email-address-list'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { GoogleToolError } from './google-api-client'

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

/** `--with` entries (`sam@x.com` or `"Lee, Sam" <sam@x.com>`) as lowercased addresses. */
export function attendeeEmails(entries: string[]): string[] {
  return entries.map((entry) => {
    const shown = sliceAtCodeUnitLimit(entry, 80)
    if (namesSeveralMailboxes(entry)) {
      throw new GoogleToolError(
        `"${shown}" holds more than one email address. Separate attendees with commas.`
      )
    }
    const email = (firstAngleAddress(entry) ?? entry).trim().toLowerCase()
    if (!EMAIL.test(email)) {
      throw new GoogleToolError(
        `"${shown}" isn't an email address. \`orca contacts find <name>\` looks one up.`
      )
    }
    return email
  })
}

import { mailboxAddress, namesSeveralMailboxes } from '../../shared/google/email-address-list'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { GoogleToolError } from './google-api-client'

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

/** `--with` entries (`sam@x.com` or `"Lee, Sam" <sam@x.com>`) as lowercased addresses. */
export function attendeeEmails(entries: string[]): string[] {
  return entries.map((entry) => {
    if (namesSeveralMailboxes(entry)) {
      throw new GoogleToolError(
        `"${sliceAtCodeUnitLimit(entry, 80)}" names more than one email address. Put a comma between attendees.`
      )
    }
    const email = mailboxAddress(entry)
    if (email === null || !EMAIL.test(email)) {
      throw new GoogleToolError(
        `"${sliceAtCodeUnitLimit(entry, 80)}" isn't an email address. \`orca contacts find <name>\` looks one up.`
      )
    }
    return email
  })
}

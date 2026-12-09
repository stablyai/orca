import { namesSeveralMailboxes, typedMailboxAddress } from '../../shared/google/email-address-list'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { GoogleToolError } from './google-api-client'

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

function refusal(entry: string, problem: string): GoogleToolError {
  return new GoogleToolError(`"${sliceAtCodeUnitLimit(entry, 80)}" ${problem}`)
}

/** `--with` entries (`sam@x.com` or `"Lee, Sam" <sam@x.com>`) as lowercased addresses. */
export function attendeeEmails(entries: string[]): string[] {
  return entries.map((entry) => {
    if (namesSeveralMailboxes(entry)) {
      throw refusal(entry, 'holds more than one email address. Separate attendees with commas.')
    }
    const email = typedMailboxAddress(entry)
    if (email === null || !EMAIL.test(email)) {
      throw refusal(entry, "isn't an email address. `orca contacts find <name>` looks one up.")
    }
    return email
  })
}

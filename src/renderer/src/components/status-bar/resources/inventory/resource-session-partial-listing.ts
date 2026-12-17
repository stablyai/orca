import { getLocalPtyBackendId } from '../../../../../../shared/terminal/pty/lifecycle/pty-backend-id'
import {
  normalizePtySessionListing,
  type PtySessionListing,
  type PtyListedSession
} from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'

/** No Rex result means last-known rows survive; it is not positive exit evidence. */
export function mergePartialPtyListing(
  read: PtySessionListing | PtyListedSession[],
  previous: ReadonlyMap<string, PtyListedSession>
): PtySessionListing {
  const listing = normalizePtySessionListing(read)
  if (!listing.rexInventoryUnavailable) {
    return listing
  }
  return {
    ...listing,
    sessions: [
      ...listing.sessions,
      ...Array.from(previous.values()).filter((row) => getLocalPtyBackendId(row.id) === 'rex')
    ]
  }
}

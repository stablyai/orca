// How the loaded archive takes a fresh first page or an older one, without re-reading what is already loaded.
import {
  OWNER_MESSAGE_ARCHIVE_LIMIT_MAX,
  type ArchivedOwnerMessage,
  type OwnerMessageArchive
} from '#shared/owner-messages/owner-message'

export type LoadedArchive = { messages: readonly ArchivedOwnerMessage[]; more: boolean }

/** Newest closed first, then by id: the order the host pages in. */
function isOlder(message: ArchivedOwnerMessage, than: ArchivedOwnerMessage): boolean {
  return (
    message.closedAt < than.closedAt || (message.closedAt === than.closedAt && message.id > than.id)
  )
}

function capped(messages: readonly ArchivedOwnerMessage[], more: boolean): LoadedArchive {
  return messages.length > OWNER_MESSAGE_ARCHIVE_LIMIT_MAX
    ? { messages: messages.slice(0, OWNER_MESSAGE_ARCHIVE_LIMIT_MAX), more: true }
    : { messages, more }
}

/** A fresh first page replaces what it covers; older loaded pages stay as they were. */
export function withFirstPage(
  loaded: LoadedArchive | null,
  page: OwnerMessageArchive
): LoadedArchive {
  const last = page.messages.at(-1)
  if (!page.truncated || !last || !loaded) {
    return { messages: page.messages, more: page.truncated }
  }
  const older = loaded.messages.filter((message) => isOlder(message, last))
  return capped([...page.messages, ...older], older.length > 0 ? loaded.more : true)
}

/** An older page joins after the last loaded message; anything it repeats or that a refresh passed is dropped. */
export function withOlderPage(loaded: LoadedArchive, page: OwnerMessageArchive): LoadedArchive {
  const last = loaded.messages.at(-1)
  const older = last ? page.messages.filter((message) => isOlder(message, last)) : page.messages
  return capped([...loaded.messages, ...older], page.truncated)
}

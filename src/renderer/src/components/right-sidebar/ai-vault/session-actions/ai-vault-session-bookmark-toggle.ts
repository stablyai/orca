import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'
import { botGroupRoomRowSourceCwd } from '@/lib/bot-group-room-history'
import { AI_VAULT_BOOKMARKS_LIMIT_REACHED } from '../../../../../../shared/ai-vault/bookmarks/ai-vault-bookmarks'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultSessionBookmarkHost,
  isAiVaultSessionBookmarked,
  readAiVaultSessionBookmarkNote,
  setAiVaultSessionBookmarked
} from '../scope/ai-vault-session-bookmarks'

function bookmarkFailedMessage(error: unknown, bookmarked: boolean): string {
  // Matched by inclusion: IPC wraps a host error's message in its own text.
  if (error instanceof Error && error.message.includes(AI_VAULT_BOOKMARKS_LIMIT_REACHED)) {
    return translate(
      'aiVault.bookmarks.limitReached',
      'You have reached the bookmark limit. Remove a bookmark to add another.'
    )
  }
  return bookmarked
    ? translate('aiVault.bookmarks.addFailed', "Couldn't bookmark this session.")
    : translate('aiVault.bookmarks.removeFailed', "Couldn't remove this bookmark.")
}

/** Resolves once the host has the change; a refused change is reported here and resolves false. */
async function saveBookmark(
  session: AiVaultSession,
  bookmarked: boolean,
  note?: string
): Promise<boolean> {
  try {
    // A group room's row shows the group's home, but the scan finds the session in its own folder.
    await setAiVaultSessionBookmarked(
      { ...session, cwd: botGroupRoomRowSourceCwd(session), note },
      bookmarked
    )
    return true
  } catch (error) {
    toast.error(bookmarkFailedMessage(error, bookmarked))
    return false
  }
}

/**
 * Removing offers Undo once the host has dropped it: in the Bookmarks scope the row leaves at once.
 * Undo writes only to the host that removed it, since a web client can be re-paired meanwhile.
 * `announceAdd` confirms an add made away from History, where no row shows the new mark.
 */
export function toggleAiVaultSessionBookmark(
  session: AiVaultSession,
  options: { announceAdd?: boolean } = {}
): void {
  if (!isAiVaultSessionBookmarked(session)) {
    void saveBookmark(session, true).then((added) => {
      if (added && options.announceAdd) {
        toast(translate('aiVault.bookmarks.bookmarked', 'Bookmarked'))
      }
    })
    return
  }
  const removedFrom = aiVaultSessionBookmarkHost()
  const removedNote = readAiVaultSessionBookmarkNote(session)
  void saveBookmark(session, false).then((removed) => {
    if (!removed || aiVaultSessionBookmarkHost() !== removedFrom) {
      return
    }
    toast(translate('aiVault.bookmarks.removed', 'Bookmark removed'), {
      classNames: INLINE_ACTION_CLASS_NAMES,
      action: {
        label: translate('aiVault.bookmarks.undo', 'Undo'),
        onClick: () => {
          if (aiVaultSessionBookmarkHost() === removedFrom) {
            void saveBookmark(session, true, removedNote)
          }
        }
      }
    })
  })
}

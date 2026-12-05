import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'
import { AI_VAULT_BOOKMARKS_LIMIT_REACHED } from '../../../../../../shared/ai-vault/bookmarks/ai-vault-bookmarks'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  isAiVaultSessionBookmarked,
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

function saveBookmark(session: AiVaultSession, bookmarked: boolean): void {
  setAiVaultSessionBookmarked(session, bookmarked).catch((error: unknown) => {
    toast.error(bookmarkFailedMessage(error, bookmarked))
  })
}

/** Removing offers Undo: in the Bookmarks scope the row leaves the list at once. */
export function toggleAiVaultSessionBookmark(session: AiVaultSession): void {
  if (!isAiVaultSessionBookmarked(session)) {
    saveBookmark(session, true)
    return
  }
  saveBookmark(session, false)
  toast(translate('aiVault.bookmarks.removed', 'Bookmark removed'), {
    classNames: INLINE_ACTION_CLASS_NAMES,
    action: {
      label: translate('aiVault.bookmarks.undo', 'Undo'),
      onClick: () => saveBookmark(session, true)
    }
  })
}

import { BookmarkMinus, BookmarkPlus } from 'lucide-react-native'
import { aiVaultBookmarkKey } from '../../../src/shared/ai-vault/bookmarks/ai-vault-bookmarks'
import type { AiVaultSession } from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import type { Translate } from '../i18n/mobile-i18n'
import type { MobileAgentHistoryBookmarks } from './use-mobile-agent-history-bookmarks'

/** The long-press sheet's Bookmark / Remove bookmark row; none while the desktop's list is unknown or unsupported. */
export function agentHistoryBookmarkAction(
  session: AiVaultSession,
  bookmarks: MobileAgentHistoryBookmarks,
  t: Translate,
  onFailed: (message: string) => void
): ActionSheetAction | null {
  if (bookmarks.snapshot.status !== 'ready') {
    return null
  }
  const bookmarked = bookmarks.snapshot.keys.has(aiVaultBookmarkKey(session))
  return {
    id: 'bookmark',
    label: bookmarked
      ? t('agentHistory.bookmarks.remove', 'Remove bookmark')
      : t('agentHistory.bookmarks.add', 'Bookmark'),
    icon: bookmarked ? BookmarkMinus : BookmarkPlus,
    onPress: () => {
      bookmarks
        .setBookmarked(session, !bookmarked)
        .catch(() =>
          onFailed(
            bookmarked
              ? t('agentHistory.bookmarks.removeFailed', "Couldn't remove this bookmark.")
              : t('agentHistory.bookmarks.addFailed', "Couldn't bookmark this session.")
          )
        )
    }
  }
}

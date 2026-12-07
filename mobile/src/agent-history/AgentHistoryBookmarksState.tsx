import { Bookmark } from 'lucide-react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { MobileAgentHistoryBookmarks } from './use-mobile-agent-history-bookmarks'

/**
 * What the Bookmarks scope shows with no rows. "No bookmarked sessions" needs the desktop's list
 * first: before it arrives the scope waits, and a failed read offers a retry.
 */
export function AgentHistoryBookmarksState({
  bookmarks,
  bottomInset
}: {
  bookmarks: MobileAgentHistoryBookmarks
  bottomInset: number
}) {
  const t = useMobileTranslation()
  const { status, bookmarks: list } = bookmarks.snapshot
  if (status === 'error') {
    return (
      <MobileStateView
        icon={Bookmark}
        title={t('agentHistory.bookmarks.loadFailedTitle', "Couldn't load bookmarks")}
        message={t(
          'agentHistory.bookmarks.loadFailedMessage',
          'Check the connection to your computer, then try again.'
        )}
        action={{
          label: t('agentHistory.bookmarks.retry', 'Try again'),
          onPress: () => void bookmarks.refresh()
        }}
        bottomInset={bottomInset}
      />
    )
  }
  if (status !== 'ready') {
    return (
      <MobileStateView
        loading
        title={t('agentHistory.bookmarks.loading', 'Loading bookmarks…')}
        bottomInset={bottomInset}
      />
    )
  }
  return list.length === 0 ? (
    <MobileStateView
      icon={Bookmark}
      title={t('agentHistory.bookmarks.emptyTitle', 'No bookmarked sessions')}
      message={t(
        'agentHistory.bookmarks.emptyMessage',
        'Long-press a session and tap Bookmark to keep it here.'
      )}
      bottomInset={bottomInset}
    />
  ) : (
    <MobileStateView
      icon={Bookmark}
      title={t('agentHistory.bookmarks.notFoundTitle', 'Bookmarked sessions not found')}
      message={t(
        'agentHistory.bookmarks.notFoundMessage',
        'They may be on a computer that is offline, or deleted.'
      )}
      bottomInset={bottomInset}
    />
  )
}

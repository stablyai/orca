import { useEffect, useState } from 'react'
import { Bookmark, BookmarkMinus } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { AiVaultSession } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultBookmarkKey } from '../../../../../shared/ai-vault/bookmarks/ai-vault-bookmarks'
import {
  refreshAiVaultSessionBookmarks,
  useAiVaultSessionBookmarks
} from '../../right-sidebar/ai-vault/scope/ai-vault-session-bookmarks'
import { toggleAiVaultSessionBookmark } from '../../right-sidebar/ai-vault/session-actions/ai-vault-session-bookmark-toggle'
import { findTabBookmarkRow, type TabBookmarkTarget } from './tab-session-bookmark'

/**
 * Bookmark the tab's saved conversation without opening Session History. Shown once History lists
 * it and its host keeps bookmarks; a tab whose conversation isn't saved yet offers nothing.
 */
export function TabBookmarkMenuItem({
  open,
  tab,
  nativeChat
}: TabBookmarkTarget & { open: boolean }): React.JSX.Element | null {
  const t = useTranslate()
  const bookmarks = useAiVaultSessionBookmarks()
  const [row, setRow] = useState<AiVaultSession | null>(null)
  const chatSessionId = nativeChat?.sessionId
  const chatAgent = nativeChat?.agent
  useEffect(() => {
    if (!open) {
      return
    }
    let cancelled = false
    void refreshAiVaultSessionBookmarks()
    const target = {
      tab: { id: tab.id, worktreeId: tab.worktreeId },
      ...(chatSessionId ? { nativeChat: { sessionId: chatSessionId, agent: chatAgent } } : {})
    }
    // Why: a failed lookup only means the item stays hidden; the menu's other actions still work.
    findTabBookmarkRow(target, { isCancelled: () => cancelled })
      .then((found) => {
        if (!cancelled) {
          setRow(found ?? null)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [open, tab.id, tab.worktreeId, chatSessionId, chatAgent])
  if (!row || bookmarks.status !== 'ready') {
    return null
  }
  const bookmarked = bookmarks.keys.has(aiVaultBookmarkKey(row))
  return (
    <ContextMenuItem onSelect={() => toggleAiVaultSessionBookmark(row, { announceAdd: true })}>
      {bookmarked ? (
        <BookmarkMinus className="size-3.5 shrink-0" />
      ) : (
        <Bookmark className="size-3.5 shrink-0" />
      )}
      {bookmarked
        ? t('aiVault.bookmarks.remove', 'Remove Bookmark')
        : t('aiVault.bookmarks.add', 'Add Bookmark')}
    </ContextMenuItem>
  )
}

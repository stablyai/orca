import { Bookmark } from 'lucide-react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { findTabBookmarkRow } from '@/components/tab-bar/session-actions/tab-session-bookmark'
import {
  readAiVaultSessionBookmarkStatus,
  refreshAiVaultSessionBookmarks
} from '@/components/right-sidebar/ai-vault/scope/ai-vault-session-bookmarks'
import { toggleAiVaultSessionBookmark } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-bookmark-toggle'
import type { CmdJQuickAction } from './quick-actions'
import type { CmdJQuickActionContext } from './quick-action-context'

export const TOGGLE_TAB_BOOKMARK_ACTION_ID = 'toggle-tab-bookmark'

function availability(ctx: CmdJQuickActionContext) {
  return ctx.activeTabBookmarkTarget
    ? ({ available: true } as const)
    : ({ available: false, reason: 'no-active-chat' } as const)
}

export function getTabBookmarkQuickAction(): CmdJQuickAction {
  return {
    id: TOGGLE_TAB_BOOKMARK_ACTION_ID,
    kind: 'action',
    title: translate('aiVault.bookmarks.paletteTitle', 'Toggle Bookmark for This Chat'),
    description: translate(
      'aiVault.bookmarks.paletteDescription',
      'Keep the active chat in Session History’s Bookmarks, or remove it.'
    ),
    icon: Bookmark,
    verbKeywords: [
      translate('aiVault.bookmarks.verbs.bookmark', 'bookmark'),
      translate('aiVault.bookmarks.verbs.bookmarkChat', 'bookmark chat'),
      translate('aiVault.bookmarks.verbs.unbookmark', 'remove bookmark'),
      translate('aiVault.bookmarks.verbs.save', 'save chat')
    ],
    isAvailable: availability,
    run: async (ctx) => {
      const target = ctx.activeTabBookmarkTarget
      if (!target) {
        return { status: 'unavailable', reason: 'no-active-chat' }
      }
      const [row] = await Promise.all([
        findTabBookmarkRow(target, { isCancelled: () => false, userRequested: true }),
        refreshAiVaultSessionBookmarks()
      ])
      if (!row) {
        toast.error(
          translate(
            'aiVault.bookmarks.noSavedConversation',
            'This chat has no saved conversation in Session History yet.'
          )
        )
        return { status: 'ok' }
      }
      if (readAiVaultSessionBookmarkStatus() === 'unavailable') {
        toast.error(
          translate(
            'aiVault.bookmarks.unavailableDescription',
            'Update Orca on the computer this client is paired with to bookmark sessions.'
          )
        )
        return { status: 'ok' }
      }
      toggleAiVaultSessionBookmark(row, { announceAdd: true })
      return { status: 'ok' }
    }
  }
}

import { useCallback } from 'react'
import { useNotificationReplyDrafts } from '../../notifications/reply/use-notification-reply-drafts'
import {
  loadBotItemCommentDraft,
  persistBotItemCommentDraft,
  returnBotItemCommentDraft
} from './bot-item-comment-drafts'

export function useBotItemCommentNotificationDraft(key: string): void {
  const restore = useCallback(
    async (text: string) => {
      if (!(await loadBotItemCommentDraft(key))) {
        return false
      }
      returnBotItemCommentDraft(key, text)
      return persistBotItemCommentDraft(key)
    },
    [key]
  )
  useNotificationReplyDrafts(key, restore)
}

import { useCallback } from 'react'
import { useNotificationReplyDrafts } from '../../notifications/reply/use-notification-reply-drafts'
import {
  botItemCommentDraftKey,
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

export function useBotItemCommentDraftKey(hostId: string, uid: string): string {
  const key = botItemCommentDraftKey(hostId, uid)
  useBotItemCommentNotificationDraft(key)
  return key
}

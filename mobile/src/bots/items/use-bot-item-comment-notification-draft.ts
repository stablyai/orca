import { readMobileNativeChatDraftText } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { useCallback } from 'react'
import { useNotificationReplyDrafts } from '../../notifications/reply/use-notification-reply-drafts'
import { notificationReplyItemDraftScope } from '../../notifications/reply/notification-reply-draft-handoff'
import {
  loadMobileNativeChatDrafts,
  flushMobileNativeChatDraftSave
} from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-persistence'
import { returnBotItemCommentDraft } from './bot-item-comment-drafts'

export function useBotItemCommentNotificationDraft(
  hostId: string,
  uid: string,
  draftKey: string
): void {
  const restore = useCallback(
    async (text: string) => {
      const [draftHost = '', workspace = ''] = draftKey.split('\0')
      if (!(await loadMobileNativeChatDrafts(draftHost, workspace))) {
        return false
      }
      returnBotItemCommentDraft(draftKey, text)
      return flushMobileNativeChatDraftSave(draftKey, readMobileNativeChatDraftText(draftKey))
    },
    [draftKey]
  )
  useNotificationReplyDrafts(notificationReplyItemDraftScope(hostId, uid), restore)
}

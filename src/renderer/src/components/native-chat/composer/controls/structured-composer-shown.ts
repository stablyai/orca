import { translate } from '@/i18n/i18n'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import type { NativeChatComposerNotice } from './native-chat-composer-notice'

/** A group member's session is driven by the group room; its composer only queues sends that never admit. */
export function structuredComposerShown(
  sessionId: string | null | undefined,
  canShow: boolean
): boolean {
  return !isBotGroupMemberSession(sessionId) && canShow
}

/** The notice that stands in for the composer on a group member's session, or null for other chats. */
export function structuredGroupDrivenNotice(
  sessionId: string | null | undefined
): NativeChatComposerNotice | null {
  if (!isBotGroupMemberSession(sessionId)) {
    return null
  }
  return {
    key: 'group-driven',
    text: translate(
      'components.native-chat.notices.groupDriven',
      'This bot is driven by the group room. Reply in the group.'
    ),
    kind: 'group'
  }
}

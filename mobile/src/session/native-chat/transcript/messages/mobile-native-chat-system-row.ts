import * as Chat from '../../../../../../src/shared/native-chat/native-chat-types'
import { PULL_REQUEST_EVENT_PRESENTATION } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-pull-request-event'
import {
  nativeChatNoticeBlock,
  nativeChatNoticeDisclosureKeys,
  nativeChatNoticeLook
} from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'

export type MobileNativeChatSystemRow = {
  pullRequestEvent: Chat.NativeChatTextBlock | undefined
  /** Its notice draws one summary line, so the row drops its own padding. */
  collapsedNotice: boolean
  disclosureKeys: string[]
}

/** What a system row draws from its prose; null for other roles. */
export function mobileNativeChatSystemRow(
  message: Chat.NativeChatMessage,
  drawnProse: readonly Chat.NativeChatBlock[]
): MobileNativeChatSystemRow | null {
  if (message.role !== 'system') {
    return null
  }
  const notice = nativeChatNoticeBlock(drawnProse)
  return {
    pullRequestEvent: drawnProse.find(
      (block): block is Chat.NativeChatTextBlock =>
        Chat.isTextBlock(block) && block.presentation === PULL_REQUEST_EVENT_PRESENTATION
    ),
    collapsedNotice:
      notice !== undefined && nativeChatNoticeLook(notice).kind === 'collapsed-notice',
    disclosureKeys: nativeChatNoticeDisclosureKeys(message)
  }
}

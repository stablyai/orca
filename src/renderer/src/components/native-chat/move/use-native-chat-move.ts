import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatComposerNotice } from '../composer/controls/native-chat-composer-notice'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { useMovedChatPictures } from './moved-chat-pictures'
import { useMovableStructuredChat } from './use-movable-structured-chat'
import { useNativeChatMovedPlace } from './use-native-chat-moved-place'

/** Everything a chat's pane has to do with moving: whether it can, is on its way, went or arrived. */
export function useNativeChatMove({
  pane,
  worktreeId,
  agentLabel,
  isBot,
  journalItems
}: {
  pane: Omit<NativeChatStructuredViewProps, 'mode'>
  worktreeId: string | null
  agentLabel: string
  isBot: boolean
  journalItems: readonly AgentJournalRenderItem[]
}) {
  const place = useNativeChatMovedPlace({ ...pane, agentLabel }, worktreeId)
  const sendBlockedReason = place?.sendBlockedReason
  return {
    // One that is leaving has nothing to click until it is there or back.
    movable: useMovableStructuredChat({
      pane,
      stays: sendBlockedReason === undefined && !isBot
    }),
    pictures: useMovedChatPictures(pane.sessionId, pane.target, journalItems),
    sendBlockedReason,
    /** While it is away its own line stands alone; other notices are about working here. */
    noticesBeside: (notices: NativeChatComposerNotice[]) =>
      place
        ? sendBlockedReason === undefined
          ? [...place.notices, ...notices]
          : place.notices
        : notices
  }
}

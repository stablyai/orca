import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatComposerNotice } from '../composer/controls/native-chat-composer-notice'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { useMovedChatPictures } from './moved-chat-pictures'
import { useNativeChatMoveNote, useNativeChatMovedPlace } from './use-native-chat-moved-place'

/** Everything a chat's pane has to do with moving: is it on its way, went or arrived. */
export function useNativeChatMove({
  pane,
  worktreeId,
  agentLabel,
  journalItems
}: {
  pane: Omit<NativeChatStructuredViewProps, 'mode'>
  worktreeId: string | null
  agentLabel: string
  journalItems: readonly AgentJournalRenderItem[]
}) {
  const note = useNativeChatMoveNote(pane.sessionId, pane.target)
  const place = useNativeChatMovedPlace({ ...pane, agentLabel }, worktreeId, note)
  const sendBlockedReason = place?.sendBlockedReason
  return {
    pictures: useMovedChatPictures(!!note?.movedFrom, journalItems),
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

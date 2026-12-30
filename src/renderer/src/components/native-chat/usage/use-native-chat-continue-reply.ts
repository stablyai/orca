import { useCallback, useMemo, type RefObject } from 'react'
import { completeNativeChatStructuredUserAction } from '@/components/native-chat/composer/submit/native-chat-structured-user-action'
import type { NativeChatStructuredComposerTransport } from '@/components/native-chat/composer/submit/native-chat-structured-composer-transport'
import { getStructuredAgentSessionPendingSends } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { continuableReplyRow } from '#shared/native-chat/transcript/continuation/native-chat-continuable-reply'

/** Continue on the newest reply that ended early: the person's own "Continue" message. */
export function useNativeChatContinueReply(input: {
  rows: readonly AgentJournalRenderItem[]
  currentTurnItemId: string | null
  /** The chat can take a message now. */
  free: boolean
  sessionId: string
  agent: AgentType
  latestTransport: RefObject<NativeChatStructuredComposerTransport>
  reportComposerError: (text: null) => void
  focusComposer: () => void
}): { continuableReplyRowId: string | null; continueReply: (hadFocus?: boolean) => void } {
  const { rows, currentTurnItemId, sessionId, agent } = input
  const { latestTransport, reportComposerError, focusComposer } = input
  const rowId = useMemo(
    () => continuableReplyRow(rows, currentTurnItemId),
    [rows, currentTurnItemId]
  )
  const continueReply = useCallback(
    (hadFocus = false): void => {
      if (getStructuredAgentSessionPendingSends(sessionId).some((e) => e.phase === 'sending')) {
        return
      }
      reportComposerError(null)
      const transport = latestTransport.current
      const admission = transport.send('Continue', [], { callerKeepsText: true })
      if (admission === false) {
        return
      }
      completeNativeChatStructuredUserAction(
        agent,
        transport,
        admission === true ? transport.onSubmitted : undefined
      )
      if (hadFocus) {
        focusComposer()
      }
    },
    [sessionId, reportComposerError, focusComposer, agent, latestTransport]
  )
  return { continuableReplyRowId: input.free ? rowId : null, continueReply }
}

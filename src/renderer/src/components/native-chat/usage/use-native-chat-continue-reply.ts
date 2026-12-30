import { useCallback, useMemo, useState, type RefObject } from 'react'
import { completeNativeChatStructuredUserAction } from '@/components/native-chat/composer/submit/native-chat-structured-user-action'
import type { NativeChatStructuredComposerTransport } from '@/components/native-chat/composer/submit/native-chat-structured-composer-transport'
import {
  getStructuredAgentSessionPendingSends,
  publishStructuredAgentSessionSends
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { continuableReplyRow } from '#shared/native-chat/transcript/continuation/native-chat-continuable-reply'

/** Continue on the newest reply that ended early: the person's own "Continue" message, which the
 *  host takes only while that reply is still the newest. */
export function useNativeChatContinueReply(input: {
  rows: readonly AgentJournalRenderItem[]
  /** The newest turn when it failed and the chat can take a message now; else nothing is looked up. */
  failedTurnItemId: string | null
  sessionId: string
  agent: AgentType
  latestTransport: RefObject<NativeChatStructuredComposerTransport>
  reportComposerError: (text: null) => void
  focusComposer: () => void
}) {
  const { rows, failedTurnItemId, sessionId, agent } = input
  const { latestTransport, reportComposerError, focusComposer } = input
  const [refused, setRefused] = useState<string | null>(null)
  const rowId = useMemo(
    () => (failedTurnItemId === null ? null : continuableReplyRow(rows, failedTurnItemId)),
    [rows, failedTurnItemId]
  )
  const turnItemId = rowId === null ? null : failedTurnItemId
  const continueReply = useCallback(
    (hadFocus = false): void => {
      if (
        turnItemId === null ||
        getStructuredAgentSessionPendingSends(sessionId).some((e) => e.phase === 'sending')
      ) {
        return
      }
      setRefused(null)
      reportComposerError(null)
      publishStructuredAgentSessionSends(sessionId, { notice: null })
      const transport = latestTransport.current
      const admission = transport.send('Continue', [], {
        callerKeepsText: true,
        failedTurnContinuationOfTurnItemId: turnItemId,
        onSettled: (outcome) => {
          if (outcome === 'returned') {
            setRefused(turnItemId)
          }
        }
      })
      if (admission === false) {
        setRefused(turnItemId)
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
    [turnItemId, sessionId, reportComposerError, focusComposer, agent, latestTransport]
  )
  const offered = useMemo(
    () => (rowId === null ? null : { rowId, onContinue: continueReply }),
    [rowId, continueReply]
  )
  return {
    continuableReply: offered,
    continueReplyRefused: refused !== null && refused === turnItemId,
    dismissContinueReplyRefusal: () => setRefused(null)
  }
}

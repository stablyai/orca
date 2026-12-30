import { useCallback, useMemo, useState, type RefObject } from 'react'
import { completeNativeChatStructuredUserAction } from '@/components/native-chat/composer/submit/native-chat-structured-user-action'
import type { NativeChatStructuredComposerTransport } from '@/components/native-chat/composer/submit/native-chat-structured-composer-transport'
import {
  getStructuredAgentSessionPendingSends,
  publishStructuredAgentSessionSends
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import type { AgentSessionLatestTurn } from '#shared/agent-session/agent-session-wire'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { continuableReply } from '#shared/native-chat/transcript/continuation/native-chat-continuable-reply'

/** Continue on the newest reply that ended early: the person's own "Continue" message, which the
 *  host takes only while that reply is still the newest. */
export function useNativeChatContinueReply(input: {
  rows: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  latestTurn: AgentSessionLatestTurn | null | undefined
  /** The chat can take a message now; until then nothing is looked up. */
  free: boolean
  sessionId: string
  agent: AgentType
  latestTransport: RefObject<NativeChatStructuredComposerTransport>
  reportComposerError: (text: null) => void
  focusComposer: () => void
}) {
  const { rows, submissions, latestTurn, free, sessionId, agent } = input
  const { latestTransport, reportComposerError, focusComposer } = input
  const [refused, setRefused] = useState<string | null>(null)
  const reply = useMemo(
    () => (free ? continuableReply(rows, submissions, latestTurn) : null),
    [free, rows, submissions, latestTurn]
  )
  const turnItemId = reply?.turnItemId ?? null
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
  const rowId = reply?.rowId
  const offered = useMemo(
    () => (rowId === undefined ? null : { rowId, onContinue: continueReply }),
    [rowId, continueReply]
  )
  return {
    continuableReply: offered,
    continueReplyRefused: refused !== null && refused === turnItemId,
    dismissContinueReplyRefusal: () => setRefused(null)
  }
}

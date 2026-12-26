// Continue for a turn a lost connection ended, and the same continue by itself once the
// API answers again. Only for chats on this machine: a paired server has its own network.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalCardSubmission } from '../../../../../shared/agent-session/requests/agent-session-queued-submission'
import {
  isNativeChatNetworkCutAutoContinuable,
  latestNativeChatNetworkFailureCut,
  NATIVE_CHAT_NETWORK_CONTINUE_MESSAGE
} from '../../../../../shared/native-chat/transcript/continuation/native-chat-network-failure-cut'
import { completeNativeChatStructuredUserAction } from '@/components/native-chat/composer/submit/native-chat-structured-user-action'
import {
  getStructuredAgentSessionPendingSends,
  publishStructuredAgentSessionSends,
  type StructuredAgentSessionPendingSend
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-pending-sends'
import type { NativeChatStructuredComposerTransport } from '@/components/native-chat/composer/submit/native-chat-structured-composer-transport'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { useAgentApiReachable } from './use-agent-api-reachable'

/** Automatic continues per chat in one app run; a connection that keeps failing stops asking. */
const MAX_AUTO_CONTINUES_PER_CHAT = 3
const autoTriedTurns = new Set<string>()
const autoContinuesByChat = new Map<string, number>()

export type NativeChatNetworkContinue = {
  /** The error row that gets Continue, while the latest turn ended on a lost connection and Continue can send. */
  rowItemId: string | null
  continueNow: (hadFocus?: boolean) => void
  /** Orca is waiting for the API to answer, then continues by itself. */
  autoWaiting: boolean
  /** Stops the automatic continue for this turn; Continue stays. */
  cancelAuto: () => void
  /** The turn whose Continue failed, so the composer shows the error. */
  failedTurnItemId: string | null
  clearFailure: () => void
}

export function useNativeChatNetworkContinue(input: {
  target: RuntimeClientTarget
  agent: AgentType
  sessionId: string
  structureRows: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalCardSubmission[]
  latestTurn?: AgentSessionLatestTurn | null
  isWorking: boolean
  resuming: boolean
  pending: readonly Pick<StructuredAgentSessionPendingSend, 'phase'>[]
  transport: NativeChatStructuredComposerTransport
  reportComposerError: (text: null) => void
  focusComposer: () => void
}): NativeChatNetworkContinue {
  const { target, agent, sessionId, structureRows, submissions, latestTurn } = input
  const { transport, reportComposerError, focusComposer } = input
  const latestTransport = useRef(transport)
  useLayoutEffect(() => {
    latestTransport.current = transport
  }, [transport])
  const cut = useMemo(
    () => latestNativeChatNetworkFailureCut(structureRows, submissions, latestTurn),
    [structureRows, submissions, latestTurn]
  )
  const [failure, setFailure] = useState<string | null>(null)
  const [cancelledTurn, setCancelledTurn] = useState<string | null>(null)
  // When this chat view opened: a failure more than a day older than that stays manual.
  const [openedAt] = useState(() => Date.now())
  const sending = input.pending.some((entry) => entry.phase === 'sending')
  const turnItemId =
    cut &&
    !input.isWorking &&
    !input.resuming &&
    !sending &&
    !transport.sendOut &&
    transport.sendBlockedReason === undefined
      ? cut.turnItemId
      : null

  const continueNow = useCallback(
    (hadFocus = false): boolean => {
      if (
        turnItemId === null ||
        getStructuredAgentSessionPendingSends(sessionId).some((entry) => entry.phase === 'sending')
      ) {
        return false
      }
      const failedTurn = turnItemId
      publishStructuredAgentSessionSends(sessionId, { notice: null })
      const current = latestTransport.current
      const admission = current.send(NATIVE_CHAT_NETWORK_CONTINUE_MESSAGE, [], {
        callerKeepsText: true,
        onSettled: (outcome) => {
          if (outcome === 'returned') {
            setFailure(failedTurn)
          }
        }
      })
      if (admission === false) {
        setFailure(failedTurn)
        return false
      }
      completeNativeChatStructuredUserAction(
        agent,
        current,
        admission === true ? current.onSubmitted : undefined
      )
      if (hadFocus) {
        focusComposer()
      }
      return true
    },
    [turnItemId, sessionId, focusComposer, agent]
  )

  const autoAllowed =
    turnItemId !== null &&
    cut !== null &&
    target.kind === 'local' &&
    cancelledTurn !== turnItemId &&
    !autoTriedTurns.has(turnItemId) &&
    (autoContinuesByChat.get(sessionId) ?? 0) < MAX_AUTO_CONTINUES_PER_CHAT &&
    isNativeChatNetworkCutAutoContinuable(cut, openedAt)
  const reachable = useAgentApiReachable(agent, autoAllowed)
  // Typing since the error means the person is writing their own next message.
  useEffect(() => {
    if (!autoAllowed || turnItemId === null) {
      return
    }
    const scopeKey = structuredAgentSessionDraftScopeKey(sessionId)
    const typedBefore = readNativeChatComposerDraft(scopeKey).text
    return subscribeToNativeChatComposerDraft(scopeKey, () => {
      if (readNativeChatComposerDraft(scopeKey).text !== typedBefore) {
        autoTriedTurns.add(turnItemId)
        setCancelledTurn(turnItemId)
      }
    })
  }, [autoAllowed, turnItemId, sessionId])
  useEffect(() => {
    if (!autoAllowed || !reachable || turnItemId === null || cut === null) {
      return
    }
    autoTriedTurns.add(turnItemId)
    // The API can stay unreachable past the limit while this view is open.
    if (!isNativeChatNetworkCutAutoContinuable(cut, Date.now())) {
      setCancelledTurn(turnItemId)
      return
    }
    if (continueNow()) {
      autoContinuesByChat.set(sessionId, (autoContinuesByChat.get(sessionId) ?? 0) + 1)
    }
  }, [autoAllowed, reachable, turnItemId, cut, sessionId, continueNow])

  const continueFromRow = useCallback(
    (hadFocus?: boolean): void => {
      if (turnItemId === null) {
        return
      }
      // A Continue click is the person's newer action, so it clears the last error.
      setFailure(null)
      reportComposerError(null)
      void continueNow(hadFocus)
    },
    [turnItemId, reportComposerError, continueNow]
  )
  const clearFailure = useCallback(() => setFailure(null), [])
  const cancelAuto = useCallback(() => {
    if (turnItemId !== null) {
      autoTriedTurns.add(turnItemId)
      setCancelledTurn(turnItemId)
    }
  }, [turnItemId])
  return {
    rowItemId: turnItemId !== null ? (cut?.rowItemId ?? null) : null,
    continueNow: continueFromRow,
    autoWaiting: autoAllowed,
    cancelAuto,
    failedTurnItemId: failure !== null && failure === cut?.turnItemId ? failure : null,
    clearFailure
  }
}

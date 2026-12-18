import type { RuntimeClient } from '../runtime/client'
import { isFinalAgentSessionReadRefusal } from '../../shared/agent-session/failures/structured-agent-session-read-refusal'
import type { AgentSessionCurrentRequestsPiece } from '../../shared/agent-session/requests/agent-session-current-requests-wire'
import {
  legacyAgentSessionSelectedOptionId,
  type AgentSessionQuestionAnswer
} from '../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { startStructuredAgentSessionLiveRead } from '../../shared/agent-session/view/live-read/structured-agent-session-live-read'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionState
} from '../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  pendingStructuredSessionPrompts,
  type StructuredPromptItem
} from '../../shared/agent-session/view/structured-agent-session-message-projection'
import { projectStructuredAgentSessionStatus } from '../../shared/agent-session/view/structured-agent-session-projection'
import {
  runningStructuredAgentSessionTurnId,
  structuredAgentSessionHostSaysWorking
} from '../../shared/agent-session/view/structured-agent-session-live-turn'
import {
  cancelChatAttachTurn,
  dispatchChatAttachSend,
  formatIncompatibleStreamMessage,
  reconcileSubmissionNotices,
  respondChatAttachPrompt,
  subscribeChatAttachStream
} from './chat-attach-rpc'
import {
  createChatAttachStatusMonitor,
  readChatAttachCapabilities,
  selectOpenAsyncQuestion,
  type ChatAttachTarget
} from './chat-attach-status'
export { resolveChatAttachTarget, type ChatAttachTarget } from './chat-attach-status'

export type ChatAttachSession = ReturnType<typeof createChatAttachSession>

export function createChatAttachSession(args: {
  client: RuntimeClient
  target: ChatAttachTarget
  onStateChange: () => void
  onNotice: (message: string) => void
}) {
  const { client, target, onStateChange, onNotice } = args
  const caps = readChatAttachCapabilities(target.hostCapabilities)

  let state: StructuredAgentSessionState = { ...EMPTY_STRUCTURED_AGENT_SESSION, status: 'loading' }
  let contactLost = false
  let failedFinally = false
  let stopping = false
  let skippedAsyncItemId: string | null = null
  const inFlightPromptIds = new Set<string>()
  const seenSubmissions = new Map<string, string>()
  const statusMonitor = createChatAttachStatusMonitor({
    client,
    sessionId: target.sessionId,
    onUpdate: onStateChange
  })

  const isWorking = (): boolean =>
    structuredAgentSessionHostSaysWorking(
      state.working,
      () =>
        projectStructuredAgentSessionStatus(state.items, state.submissions, state.fence) ===
        'working'
    )

  const pendingPrompts = (): StructuredPromptItem[] =>
    pendingStructuredSessionPrompts({
      journalItems: state.items,
      currentRequests: state.currentRequests,
      actionablePromptIds: state.actionablePromptIds
    })

  const openAsyncQuestion = () =>
    pendingPrompts().length > 0
      ? undefined
      : selectOpenAsyncQuestion({
          items: state.items,
          submissions: state.submissions,
          hostAwaitsQuestion: statusMonitor.getHostAwaitsQuestion(),
          hostSkippedThrough: statusMonitor.getHostSkippedThrough(),
          skippedAsyncItemId
        })

  const reduce = (action: Parameters<typeof reduceStructuredAgentSession>[1]): void => {
    state = reduceStructuredAgentSession(state, action)
    onStateChange()
  }

  const failIncompatibleStream = (error: unknown): void => {
    failedFinally = true
    contactLost = false
    liveRead.dispose()
    reduce({ type: 'error', message: formatIncompatibleStreamMessage(client.isRemote, error) })
  }
  const noopUnsub = () => () => {}

  const liveRead = startStructuredAgentSessionLiveRead({
    sessionId: target.sessionId,
    subscribe: (params, onEvent, onError, onClose) =>
      subscribeChatAttachStream({
        client,
        params,
        onEvent,
        onError,
        onClose,
        onIncompatible: failIncompatibleStream
      }),
    textAppend: caps.textAppend,
    liveTextViewer: {
      supported: caps.liveTextViewerSupported,
      shown: () => true,
      subscribeShown: noopUnsub,
      setShown: async () => {}
    },
    readCurrentRequests: async (req) =>
      (await client.call<AgentSessionCurrentRequestsPiece>('agentSession.currentRequests', req))
        .result,
    subscribeRetryNow: noopUnsub,
    getCursor: () => state.cursor,
    applyEvent: (event, options) => {
      state = reduceStructuredAgentSession(state, {
        type: 'event',
        event,
        opensSubscription: options?.opensSubscription
      })
      contactLost = failedFinally = false
      reconcileSubmissionNotices({
        submissions: state.submissions,
        seen: seenSubmissions,
        isReset: event.type === 'snapshot' || event.type === 'reset',
        onNotice
      })
      if (!isWorking()) {
        stopping = false
      }
      onStateChange()
    },
    applyRequests: reduce,
    applyError: (message, refusal) => {
      failedFinally = isFinalAgentSessionReadRefusal(refusal)
      reduce({ type: 'error', message, refusal })
    },
    onContactLost: () => void ((contactLost = true), onStateChange()),
    onHistoryReadInvalidated: () => {}
  })

  const requireFence = (): number | null => {
    if (state.fence !== null) {
      return state.fence
    }
    onNotice('Still syncing with the chat session; try again in a moment.')
    return null
  }

  const respondPrompt = async (
    item: StructuredPromptItem,
    kind: 'approval' | 'question',
    fields: Record<string, unknown>
  ): Promise<void> => {
    const fence = inFlightPromptIds.has(item.itemId) ? null : requireFence()
    if (fence === null) {
      return
    }
    inFlightPromptIds.add(item.itemId)
    try {
      await respondChatAttachPrompt({
        client,
        sessionId: target.sessionId,
        fence,
        itemId: item.itemId,
        revision: item.revision,
        kind,
        fields,
        onNotice
      })
    } finally {
      inFlightPromptIds.delete(item.itemId)
    }
  }

  return {
    target,
    getState: () => state,
    isContactLost: () => contactLost,
    isFailedFinally: () => failedFinally,
    isStopping: () => stopping,
    isWorking,
    pendingPrompts,
    openAsyncQuestion,
    send: async (
      text: string,
      options?: { now?: boolean }
    ): Promise<{ ok: boolean; restoreDraft: boolean }> => {
      const fence = text.trim().length > 0 ? requireFence() : null
      if (fence === null) {
        return { ok: false, restoreDraft: text.trim().length > 0 }
      }
      const outcome = await dispatchChatAttachSend({
        client,
        sessionId: target.sessionId,
        fence,
        text,
        now: Boolean(options?.now),
        queueSupported: caps.queueSupported,
        seenSubmissions,
        onNotice
      })
      if (outcome.ok) {
        stopping = false
      }
      onStateChange()
      return outcome
    },
    cancel: async () => {
      const fence = requireFence()
      const turnId = caps.conversationStopSupported
        ? undefined
        : (runningStructuredAgentSessionTurnId(state) ?? undefined)
      if (fence === null || (!caps.conversationStopSupported && !turnId)) {
        return
      }
      if (isWorking()) {
        stopping = true
        onStateChange()
      }
      const res = await cancelChatAttachTurn({
        client,
        sessionId: target.sessionId,
        fence,
        turnId,
        onNotice
      })
      if (!res.ok || !res.cancelled || !isWorking()) {
        stopping = false
        onStateChange()
      }
    },
    respondToApproval: (item: StructuredPromptItem, optionId: string, feedback?: string) =>
      respondPrompt(item, 'approval', {
        optionId,
        ...(feedback !== undefined ? { feedback } : {})
      }),
    respondToQuestion: (item: StructuredPromptItem, answers: AgentSessionQuestionAnswer[]) => {
      if (!caps.questionAnswersSupported && item.body.kind === 'question') {
        const optionId = legacyAgentSessionSelectedOptionId(item.body, answers)
        if (!optionId) {
          onNotice('This host requires an updated Orca version to submit this question answer.')
          return Promise.resolve()
        }
        return respondPrompt(item, 'question', { optionId })
      }
      return respondPrompt(item, 'question', { answers })
    },
    skipAsyncQuestions: async (itemId: string) => {
      const prev = skippedAsyncItemId
      skippedAsyncItemId = itemId
      onStateChange()
      await client
        .call('agentSession.skipAsyncQuestions', { sessionId: target.sessionId, itemId })
        .catch((error: unknown) => {
          if (skippedAsyncItemId === itemId) {
            skippedAsyncItemId = prev
            onStateChange()
          }
          onNotice(error instanceof Error ? error.message : String(error))
        })
    },
    dispose: () => void (statusMonitor.dispose(), liveRead.dispose())
  }
}

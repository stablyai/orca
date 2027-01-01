import { useMobileAsyncQuestionHides } from './use-mobile-native-chat-prompt-dismiss'
import type { AskPrompt } from '#shared/native-chat/input/questions/native-chat-ask-types'
import type {
  AskAnswerSelection,
  NativeChatAnswerSendHooks
} from '#shared/native-chat/input/questions/native-chat-ask-answer'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { MobileNativeChatController } from '../../mobile-native-chat-controller-contract'
import type { useMobileBridgeChatPromptWrites } from './use-mobile-bridge-chat-prompt-writes'
import {
  dropMobileNativeChatPromptDraft,
  mobileNativeChatAskDraftKey,
  useTerminalAskWait
} from './mobile-native-chat-prompt-drafts'
import { useMobileNativeChatAskDismiss } from './use-mobile-native-chat-ask-dismiss'
import { useMobileNativeChatPromptCards } from './use-mobile-native-chat-prompt-cards'
import { useMobileNativeChatPrompts } from './use-mobile-native-chat-prompts'
import type { useMobileNativeChatSession } from '../../conversation/use-mobile-native-chat-session'
import type { useMobileStructuredAgentSession } from '../../agent-session/use-mobile-structured-agent-session'
import { useNativeChatAcceptedAction } from './use-native-chat-action-outcomes'

// Read the chat's ask and permission/question prompts and route their answers to the active lane.
export function useMobileNativeChatPromptController({
  enabled,
  structured,
  status,
  session,
  scopeKey,
  sessionId,
  streamIdentity,
  asyncSourceScope,
  visible,
  terminal,
  onSendResolved
}: {
  enabled: boolean
  structured: ReturnType<typeof useMobileStructuredAgentSession> | null
  status: AgentStatusEntry | null | undefined
  session: Pick<
    ReturnType<typeof useMobileNativeChatSession>,
    'messages' | 'transcriptLoading' | 'status'
  >
  scopeKey: string | null
  sessionId: string | null
  streamIdentity: string
  asyncSourceScope: string
  visible: boolean
  /** Terminal-bridge writes; a structured chat answers through its own session. */
  terminal: Pick<
    ReturnType<typeof useMobileBridgeChatPromptWrites>,
    'answerAsk' | 'cancelAsk' | 'respondPermission'
  >
  onSendResolved: () => void
}): Pick<
  MobileNativeChatController,
  | 'nativeChatPermission'
  | 'nativeChatQuestion'
  | 'nativeChatQuestionAttachTo'
  | 'nativeChatPromptKey'
  | 'handleNativeChatRespondPermission'
  | 'handleNativeChatQuestionAnswer'
  | 'handleNativeChatCancelPrompt'
  | 'collapseNativeChatPrompt'
  | 'nativeChatCollapsedPrompt'
  | 'nativeChatAsk'
  | 'nativeChatAskPending'
  | 'nativeChatAskSendSource'
  | 'nativeChatAskKey'
  | 'nativeChatAskWait'
  | 'dismissNativeChatAsk'
  | 'collapseNativeChatAsk'
  | 'handleNativeChatAnswerAsk'
  | 'handleNativeChatCancelAsk'
> & { hasPromptCard: boolean } {
  const asyncHides = useMobileAsyncQuestionHides(scopeKey, asyncSourceScope, streamIdentity)
  const {
    permission: legacyNativeChatPermission,
    waitStartedAt: nativeChatPromptStartedAt,
    ask: nativeChatAskPrompt,
    structuredAnswer,
    answerPending,
    newestAsyncQuestionRow
  } = useMobileNativeChatPrompts({
    enabled,
    structured,
    status,
    messages: session.messages,
    transcriptLoading: session.transcriptLoading,
    asyncSourceScope,
    hiddenAsyncIds: asyncHides.hidden
  })
  // Unread or unconfirmed rows cannot prove that a dismissed prompt cleared.
  const nativeChatTranscriptSettled =
    session.status === 'ready' ||
    (session.status === 'error' && session.messages.length > 0 && !session.transcriptLoading)
  // These take the card slot from a question that is still open.
  const askDisplaced =
    (legacyNativeChatPermission ?? structured?.permission ?? structured?.question) != null
  // Restored waits can identify an answered question, but only a live wait can claim a draft.
  const draftWait = useTerminalAskWait(nativeChatPromptStartedAt === null ? null : status)
  const askDismissal = useMobileNativeChatAskDismiss({
    ask: nativeChatAskPrompt,
    dismissAsync: asyncHides.capture(
      nativeChatAskPrompt?.occurrenceIds ?? [],
      newestAsyncQuestionRow,
      structured?.asyncQuestionSkip?.save
    ),
    startedAt: nativeChatPromptStartedAt,
    draftWait,
    scopeKey,
    sessionId,
    sessionKey: nativeChatAskPrompt?.replyAsMessage ? streamIdentity : sessionId,
    observing:
      visible && (nativeChatAskPrompt != null || (nativeChatTranscriptSettled && !askDisplaced)),
    statusKnown: structured !== null || status != null
  })
  const answerAsk = useNativeChatAcceptedAction(
    async (
      prompt: AskPrompt,
      selections: AskAnswerSelection[],
      hooks?: NativeChatAnswerSendHooks
    ) => {
      const hide = asyncHides.capture(prompt.occurrenceIds ?? [])
      const accepted = await (structuredAnswer ?? terminal.answerAsk)(prompt, selections, hooks)
      // Only terminal writes acknowledge delivery; structured admission leaves retirement to rows.
      if (accepted && prompt.replyAsMessage && !structuredAnswer) {
        hide()
      }
      return accepted
    },
    onSendResolved
  )
  const cancelAsk = useNativeChatAcceptedAction(terminal.cancelAsk, onSendResolved)
  // A folded ask keeps the card's cancel on its strip: the agent waits, so the composer shows no Stop.
  const stopFoldedAsk = async (): Promise<boolean> => {
    const accepted = await cancelAsk()
    if (accepted) {
      dropMobileNativeChatPromptDraft(
        mobileNativeChatAskDraftKey(scopeKey ?? undefined, sessionId, nativeChatAskPrompt)
      )
      askDismissal.dismissAsk()
    }
    return accepted
  }
  const promptCards = useMobileNativeChatPromptCards({
    terminal: {
      permission: legacyNativeChatPermission,
      interactivePrompt: status?.interactivePrompt,
      waitStartedAt: nativeChatPromptStartedAt,
      scopeKey,
      sessionKey: streamIdentity,
      observing: visible && !structured && status != null,
      respondPermission: terminal.respondPermission
    },
    structured,
    onSendResolved
  })

  const foldedAsyncAsk =
    askDismissal.collapsedAsk !== null && nativeChatAskPrompt?.replyAsMessage === true

  return {
    // The agent isn't waiting on a folded async question, so it must not hold queued sends.
    hasPromptCard:
      legacyNativeChatPermission != null || (nativeChatAskPrompt != null && !foldedAsyncAsk),
    ...promptCards,
    nativeChatAsk: askDismissal.showAsk || askDismissal.collapsedAsk ? nativeChatAskPrompt : null,
    nativeChatAskPending: answerPending,
    nativeChatAskSendSource: structured
      ? {
          submissions: structured.submissions,
          queuedCards: structured.queued.cards,
          working: structured.isWorking
        }
      : undefined,
    nativeChatAskKey: askDismissal.askKey,
    nativeChatAskWait: draftWait,
    dismissNativeChatAsk: askDismissal.dismissAsk,
    collapseNativeChatAsk: askDismissal.collapseAsk,
    // Async questions have no waiting turn to cancel from the strip; keep Stop for blocking asks only.
    nativeChatCollapsedPrompt: askDismissal.collapsedAsk
      ? foldedAsyncAsk
        ? askDismissal.collapsedAsk
        : { ...askDismissal.collapsedAsk, stop: stopFoldedAsk }
      : promptCards.nativeChatCollapsedPrompt,
    handleNativeChatAnswerAsk: answerAsk,
    handleNativeChatCancelAsk: cancelAsk
  }
}

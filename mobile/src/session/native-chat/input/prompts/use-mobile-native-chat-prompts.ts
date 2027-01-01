import {
  aggregateAsyncQuestions,
  newestShownAsyncQuestionRow,
  scanPendingAsks
} from '#shared/native-chat/input/native-chat-ask'
import {
  heldSteerQueuedCards,
  type NativeChatAnswerSource
} from '#shared/native-chat/input/questions/native-chat-ask-answer'
import { useMemo } from 'react'
import { shownStructuredAgentSessionAsyncQuestions } from '#shared/agent-session/view/structured-agent-session-async-questions'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { AskPrompt } from '#shared/native-chat/input/questions/native-chat-ask-types'
import {
  programReportedApproval,
  resolveNativeChatInteractivePromptCard,
  type ChatApproval
} from '#shared/native-chat/input/native-chat-interactive-prompt'
import { nativeChatPromptWaitStartedAt } from '#shared/native-chat/input/approvals/native-chat-prompt-dismiss-key'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  useMobileStructuredAsyncQuestion,
  type MobileStructuredAskSession
} from './use-mobile-structured-async-question'

type MobileNativeChatPrompts = {
  /** A terminal chat's approval; a structured chat's journal prompts are its own cards. */
  permission: ChatApproval | null
  ask: AskPrompt | null
  answerPending?: boolean
  /** The host wait's start for a status-backed card; null for a transcript-only one. */
  waitStartedAt: number | null
  /** Set in a structured chat, whose ask is answered by a send rather than a terminal write. */
  structuredAnswer: ReturnType<typeof useMobileStructuredAsyncQuestion>['answer']
  /** A structured chat's queue cards and the steers its transcript draws instead. */
  queuedCards?: NativeChatAnswerSource['queuedCards']
  /** A structured chat's newest shown question row, which its host saves Skip through. */
  newestAsyncQuestionRow?: string
}

export function useMobileNativeChatPrompts(args: {
  enabled: boolean
  /** A structured chat reads only its async question here; its journal prompts are its own cards. */
  structured?: MobileStructuredAskSession | null
  status: AgentStatusEntry | null | undefined
  messages: readonly NativeChatMessage[]
  // Unsettled/retained reconnect history may contain answered asks and cannot supply current prompt cards.
  transcriptLoading: boolean
  asyncSourceScope: string
  hiddenAsyncIds: ReadonlySet<string>
}): MobileNativeChatPrompts {
  const { enabled, structured = null, status, messages, transcriptLoading } = args
  const scan = useMemo(
    () => (!transcriptLoading ? scanPendingAsks(messages) : null),
    [messages, transcriptLoading]
  )
  const cards = structured?.queued?.cards
  // A steer drawn in the chat still stands for its queue card: it holds the questions it quotes.
  const queuedCards = useMemo(() => {
    const held = heldSteerQueuedCards(messages)
    return held.length > 0 ? [...(cards ?? []), ...held] : cards
  }, [cards, messages])
  const queuedTexts = useMemo(() => queuedCards?.map((card) => card.text), [queuedCards])
  const skippedThrough = structured?.asyncQuestionSkip?.skippedThrough
  const awaiting = structured?.asyncQuestionSkip?.awaiting
  const contributors = useMemo(
    () =>
      shownStructuredAgentSessionAsyncQuestions(
        scan?.contributors ?? [],
        transcriptLoading ? null : messages,
        { awaiting, skippedThrough }
      ),
    [scan, transcriptLoading, messages, awaiting, skippedThrough]
  )
  const pendingAsk = useMemo(
    () =>
      aggregateAsyncQuestions(
        contributors,
        args.asyncSourceScope,
        args.hiddenAsyncIds,
        queuedTexts
      ),
    [contributors, args.asyncSourceScope, args.hiddenAsyncIds, queuedTexts]
  )
  const transcriptAsk = scan?.blocking ?? pendingAsk
  const interactivePrompt = status?.interactivePrompt
  const toolName = status?.toolName
  const agent = status?.agentType
  const reportedApproval = programReportedApproval(status)
  const card = useMemo(
    () =>
      resolveNativeChatInteractivePromptCard({
        interactivePrompt,
        toolName,
        agent,
        reportedApproval,
        messages,
        transcriptAsk,
        transcriptSettled: !transcriptLoading
      }),
    [
      interactivePrompt,
      toolName,
      agent,
      reportedApproval,
      messages,
      transcriptLoading,
      transcriptAsk
    ]
  )
  const structuredAsk = useMobileStructuredAsyncQuestion({
    structured,
    pendingAsk,
    transcriptLoading
  })
  if (structured) {
    return {
      permission: null,
      ask: enabled ? structuredAsk.ask : null,
      answerPending: scan?.pendingAnswerId !== undefined,
      waitStartedAt: null,
      structuredAnswer: structuredAsk.answer,
      queuedCards,
      newestAsyncQuestionRow: newestShownAsyncQuestionRow(
        contributors,
        args.asyncSourceScope,
        pendingAsk
      )
    }
  }
  // An approval needs no resolved chat; an ask waits for one.
  const shown = enabled || card?.kind === 'approval' ? card : null
  const ask = shown?.kind === 'question' ? shown.prompt : null
  return {
    structuredAnswer: null,
    permission: shown?.kind === 'approval' ? shown.approval : null,
    ask,
    // Async questions follow their transcript occurrence, even when a relay restamps the wait.
    waitStartedAt: ask?.replyAsMessage ? null : nativeChatPromptWaitStartedAt(shown, status)
  }
}

import {
  aggregateAsyncQuestions,
  newestShownAsyncQuestionRow,
  scanPendingAsks
} from '../../../../../../src/shared/native-chat/input/native-chat-ask'
import { useEffect, useMemo, useRef, useState } from 'react'
import { shownStructuredAgentSessionAsyncQuestions } from '../../../../../../src/shared/agent-session/view/structured-agent-session-async-questions'
import type { AgentStatusEntry } from '../../../../../../src/shared/agent-status/contracts/agent-status-types'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import {
  resolveNativeChatInteractivePromptCard,
  type ChatApproval
} from '../../../../../../src/shared/native-chat/input/native-chat-interactive-prompt'
import { nativeChatPromptWaitStartedAt } from '../../../../../../src/shared/native-chat/input/approvals/native-chat-prompt-dismiss-key'
import {
  takeNewAsyncQuestions,
  type SeenAsyncQuestions
} from '../../../../../../src/shared/native-chat/input/questions/native-chat-new-async-questions'
import type { MobileDictationLiveText } from '../../../../dictation/use-mobile-dictation-announcements'
import { useAccessibilityAnnouncer } from '../../../../platform/accessibility/accessibility-announcer'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  useMobileStructuredAsyncQuestion,
  type MobileStructuredAskSession
} from './use-mobile-structured-async-question'

// The shell refuses to speak longer text; the card still shows the whole question.
const MAX_SPOKEN_CHARS = 500

export type MobileNativeChatPrompts = {
  /** A terminal chat's approval; a structured chat's journal prompts are its own cards. */
  permission: ChatApproval | null
  ask: AskPrompt | null
  answerPending?: boolean
  /** The host wait's start for a status-backed card; null for a transcript-only one. */
  waitStartedAt: number | null
  /** Set in a structured chat, whose ask is answered by a send rather than a terminal write. */
  structuredAnswer: ReturnType<typeof useMobileStructuredAsyncQuestion>['answer']
  /** A new question the shell could not speak, for the page's live region. */
  questionLiveText: MobileDictationLiveText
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
  const announce = useAccessibilityAnnouncer()
  const [questionLiveText, setQuestionLiveText] = useState({ id: 0, text: '' })
  const seen = useRef<SeenAsyncQuestions | null>(null)
  const askedHere = enabled && structured !== null ? scan?.contributors : undefined
  useEffect(() => {
    const words = askedHere ? takeNewAsyncQuestions(seen, args.asyncSourceScope, askedHere) : ''
    if (words) {
      void announce(words.slice(0, MAX_SPOKEN_CHARS)).then((spoken) => {
        // The reader may have moved to another chat meanwhile.
        if (!spoken && seen.current?.sourceKey === args.asyncSourceScope) {
          setQuestionLiveText((current) => ({ id: current.id + 1, text: words }))
        }
      })
    }
  }, [askedHere, args.asyncSourceScope, announce])
  const queuedCards = structured?.queued?.cards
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
  const card = useMemo(
    () =>
      resolveNativeChatInteractivePromptCard({
        interactivePrompt,
        toolName,
        agent,
        messages,
        transcriptAsk,
        transcriptSettled: !transcriptLoading
      }),
    [interactivePrompt, toolName, agent, messages, transcriptLoading, transcriptAsk]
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
      answerPending: scan?.answerPending === true,
      waitStartedAt: null,
      structuredAnswer: structuredAsk.answer,
      questionLiveText,
      newestAsyncQuestionRow: newestShownAsyncQuestionRow(
        contributors,
        args.asyncSourceScope,
        pendingAsk
      )
    }
  }
  // An approval needs no resolved chat; an ask waits for one.
  const shown = enabled || card?.kind === 'approval' ? card : null
  return {
    structuredAnswer: null,
    questionLiveText,
    permission: shown?.kind === 'approval' ? shown.approval : null,
    ask: shown?.kind === 'question' ? shown.prompt : null,
    waitStartedAt: nativeChatPromptWaitStartedAt(shown, status)
  }
}

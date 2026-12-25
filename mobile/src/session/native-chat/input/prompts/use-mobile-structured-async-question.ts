import { useCallback } from 'react'
import {
  formatAskAnswer,
  type AskAnswerSelection,
  type NativeChatAnswerSendHooks
} from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-answer'
import { nativeChatAnswerSendIntent } from '../../../../../../src/shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import type { QueuedMessageCard } from '../../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
import type { useMobileStructuredAgentSession } from '../../agent-session/use-mobile-structured-agent-session'

export type MobileStructuredAskSession = Pick<
  ReturnType<typeof useMobileStructuredAgentSession>,
  'permission' | 'question' | 'sendWithOutcome' | 'sendFollowUp'
> & {
  /** The host's saved Skip; absent on a host that keeps none. */
  asyncQuestionSkip?: ReturnType<typeof useMobileStructuredAgentSession>['asyncQuestionSkip']
  /** Cards waiting in the chat's queue; one quoting a question holds it as answered. */
  submissions?: ReturnType<typeof useMobileStructuredAgentSession>['submissions']
  queued?: { cards: readonly Pick<QueuedMessageCard, 'text'>[] }
}

// Keep nonblocking structured questions pending until the next user message; answer by ordinary send without touching the draft.
export function useMobileStructuredAsyncQuestion(args: {
  structured: MobileStructuredAskSession | null
  pendingAsk: AskPrompt | null
  transcriptLoading: boolean
}): {
  ask: AskPrompt | null
  answer:
    | ((
        prompt: AskPrompt,
        selections: AskAnswerSelection[],
        hooks?: NativeChatAnswerSendHooks
      ) => Promise<boolean>)
    | null
} {
  const { structured, pendingAsk, transcriptLoading } = args
  // A journal prompt takes the card slot first, as on desktop.
  const readable =
    structured !== null && !structured.permission && !structured.question && !transcriptLoading
  const ask = readable ? pendingAsk : null
  const sendWithOutcome = structured?.sendWithOutcome
  const sendFollowUp = structured?.sendFollowUp
  const answer = useCallback(
    async (
      prompt: AskPrompt,
      selections: AskAnswerSelection[],
      hooks?: NativeChatAnswerSendHooks
    ): Promise<boolean> => {
      if (sendWithOutcome === undefined) {
        return false
      }
      const outcome = await sendWithOutcome(
        formatAskAnswer(prompt, selections),
        undefined,
        undefined,
        undefined,
        undefined,
        {
          ...nativeChatAnswerSendIntent(sendFollowUp),
          ...(hooks ? { onCreated: hooks.onCreated } : {})
        }
      )
      if (outcome === 'unknown') {
        hooks?.onUnconfirmed()
      }
      return outcome !== 'rejected'
    },
    [sendWithOutcome, sendFollowUp]
  )
  return { ask, answer: structured ? answer : null }
}

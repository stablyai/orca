import { useCallback } from 'react'
import { translate } from '../../../../i18n/mobile-i18n'
import { useHostUpdateToast } from '../../../../host-update-notice/HostUpdateNotice'
import type { AgentSessionPromptResult } from '../../../../../../src/shared/agent-session/agent-session-wire'
import type { AgentJournalQuestionItem } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import {
  AGENT_SESSION_RESPONSE_OPTION_ID_MAX_LENGTH,
  agentSessionPromptQuestions,
  decodeAgentSessionQuestionAnswers,
  isValidAgentSessionQuestionAnswers,
  legacyAgentSessionSelectedOptionId,
  type AgentSessionQuestionAnswer
} from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-question-answer'
import type { StructuredAgentSessionState } from '../../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  nativeChatAnswerSendIntent,
  type NativeChatSendFollowUp
} from '../../../../../../src/shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { awaitingCurrentRequestsAuthority } from '../../../../../../src/shared/agent-session/requests/agent-session-current-requests'
import {
  actionableStructuredApproval,
  actionableStructuredQuestion
} from './mobile-structured-actionable-prompt'
import { structuredApprovalResponseTarget } from './mobile-structured-agent-prompts'
import type {
  MobileAgentSessionWriteFields,
  StructuredAgentSessionMutate,
  StructuredAgentSessionMutationResult
} from '../../agent-session/mobile-structured-agent-session-rpc'
import type { MobileChatQuestion } from './mobile-native-chat-question'
import type { MobileComposerWriter } from '../../composer/drafts/mobile-native-chat-draft-store'
import type { useMobileStructuredSendWithOutcome } from '../../composer/delivery/use-mobile-structured-send-with-outcome'

export function useMobileStructuredPromptResponses(args: {
  approvalItemId?: string
  questionItemId?: string
  stateRef: { readonly current: StructuredAgentSessionState }
  mutate: StructuredAgentSessionMutate
  // Older hosts require answers packed into optionId.
  questionAnswersSupported: boolean | null
  onSendError: (message: string) => void
  /** Where a decline's words go when its agent takes none: sent next, or back to the draft. */
  composer?: {
    send: ReturnType<typeof useMobileStructuredSendWithOutcome>
    append: MobileComposerWriter | undefined
  }
  /** Null where steering would, or on an older host might, cancel the turn's other work. */
  sendFollowUp?: NativeChatSendFollowUp | null
}): {
  respondPermission: (optionId: string, words?: string) => Promise<boolean>
  respondQuestion: (answer: string, rendered?: MobileChatQuestion['prompt']) => Promise<boolean>
} {
  const {
    approvalItemId,
    questionItemId,
    mutate,
    onSendError,
    questionAnswersSupported,
    stateRef,
    composer,
    sendFollowUp
  } = args

  // Only a newer Orca on this chat's computer takes an answer this long.
  const hostUpdateLine = useHostUpdateToast().message
  const respondPermission = useCallback(
    async (optionId: string, words?: string): Promise<boolean> => {
      if (awaitingCurrentRequestsAuthority(stateRef.current)) {
        return false
      }
      const approval = actionableStructuredApproval(stateRef.current, approvalItemId)
      const target = structuredApprovalResponseTarget(optionId, approval)
      if (!target) {
        return false
      }
      const text = words?.trim() || undefined
      const feedback = approval?.body.declineFeedback ? text : undefined
      const handBack = composer?.append?.captureOrigin?.() ?? composer?.append
      const result = await mutate(
        'agentSession.respondToApproval',
        'agentSession.respondTo:approval',
        feedback === undefined ? target : { ...target, feedback }
      )
      if (result.status === 'unknown') {
        onSendError(
          translate(
            'chat.promptSend.responseUnconfirmed',
            'Response unconfirmed — check chat before retrying'
          )
        )
        return false
      }
      if (result.status === 'accepted' && text !== undefined && feedback === undefined) {
        // Left running: the accepted decline clears notices, which must not take this send's.
        void composer
          ?.send(text, undefined, undefined, undefined, undefined, {
            message: true,
            ...nativeChatAnswerSendIntent(sendFollowUp)
          })
          .then((outcome) => {
            if (outcome === 'rejected') {
              handBack?.(text)
            }
          })
      }
      return result.status === 'accepted'
    },
    [approvalItemId, composer, mutate, onSendError, sendFollowUp, stateRef]
  )

  const sendAnswers = useCallback(
    (
      target: { itemId: string; expectedRevision: number },
      body: Pick<AgentJournalQuestionItem, 'questions' | 'freeTextInput'>,
      answers: AgentSessionQuestionAnswer[]
    ): Promise<StructuredAgentSessionMutationResult<AgentSessionPromptResult> | null> => {
      const send = (
        fields: Omit<
          MobileAgentSessionWriteFields<'agentSession.respondToQuestion'>,
          keyof typeof target
        >
      ) =>
        mutate('agentSession.respondToQuestion', 'agentSession.respondTo:question', {
          ...target,
          ...fields
        })
      // Files were offered only by a host that takes them; packing would drop them.
      if (
        questionAnswersSupported === true ||
        answers.some((answer) => answer.attachments?.length)
      ) {
        return send({ answers })
      }
      const optionId = legacyAgentSessionSelectedOptionId(body, answers)
      if (optionId === null) {
        return Promise.resolve(null)
      }
      if (optionId.length > AGENT_SESSION_RESPONSE_OPTION_ID_MAX_LENGTH) {
        // Unknown support cannot justify packing an oversized answer; only structured answers can land.
        if (questionAnswersSupported === null) {
          return send({ answers })
        }
        onSendError(hostUpdateLine)
        return Promise.resolve(null)
      }
      return send({ optionId })
    },
    [hostUpdateLine, mutate, onSendError, questionAnswersSupported]
  )

  const respondQuestion = useCallback(
    async (answer: string, rendered?: MobileChatQuestion['prompt']): Promise<boolean> => {
      if (awaitingCurrentRequestsAuthority(stateRef.current)) {
        return false
      }
      const prompt = actionableStructuredQuestion(stateRef.current, questionItemId)
      // Claude reuses question ids across prompts, so answers must match the prompt they were picked on.
      const answers = decodeAgentSessionQuestionAnswers(answer)
      if (
        !prompt ||
        !answers ||
        rendered?.itemId !== prompt.itemId ||
        rendered.expectedRevision !== prompt.revision ||
        !isValidAgentSessionQuestionAnswers(agentSessionPromptQuestions(prompt.body), answers)
      ) {
        return false
      }
      const result = await sendAnswers(
        { itemId: prompt.itemId, expectedRevision: prompt.revision },
        prompt.body,
        answers
      )
      if (!result) {
        return false
      }
      if (result.status === 'unknown') {
        onSendError(
          translate(
            'chat.promptSend.answerUnconfirmed',
            'Answer unconfirmed — check chat before retrying'
          )
        )
        return false
      }
      return result.status === 'accepted'
    },
    [onSendError, questionItemId, sendAnswers, stateRef]
  )

  return { respondPermission, respondQuestion }
}

import { useCallback } from 'react'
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
  actionableStructuredApproval,
  actionableStructuredQuestion
} from './mobile-structured-actionable-prompt'
import { structuredApprovalResponseTarget } from './mobile-structured-agent-prompts'
import type {
  StructuredAgentSessionMutate,
  StructuredAgentSessionMutationResult
} from '../../agent-session/mobile-structured-agent-session-rpc'
import type { MobileChatQuestion } from './mobile-native-chat-question'

export function useMobileStructuredPromptResponses(args: {
  approvalItemId?: string
  questionItemId?: string
  stateRef: { readonly current: StructuredAgentSessionState }
  mutate: StructuredAgentSessionMutate
  // Older hosts require answers packed into optionId.
  questionAnswersSupported: boolean | null
  onSendError: (message: string) => void
}): {
  respondPermission: (optionId: string) => Promise<boolean>
  respondQuestion: (answer: string, rendered?: MobileChatQuestion['prompt']) => Promise<boolean>
} {
  const {
    approvalItemId,
    questionItemId,
    mutate,
    onSendError,
    questionAnswersSupported,
    stateRef
  } = args

  // Only a newer Orca on this chat's computer takes an answer this long.
  const hostUpdateLine = useHostUpdateToast().message
  const respondPermission = useCallback(
    async (optionId: string): Promise<boolean> => {
      const target = structuredApprovalResponseTarget(
        optionId,
        actionableStructuredApproval(stateRef.current, approvalItemId)
      )
      if (!target) {
        return false
      }
      const result = await mutate<AgentSessionPromptResult>(
        'agentSession.respondToApproval',
        'agentSession.respondTo:approval',
        target
      )
      if (result.status === 'unknown') {
        onSendError('Response unconfirmed — check chat before retrying')
        return false
      }
      return result.status === 'accepted'
    },
    [approvalItemId, mutate, onSendError, stateRef]
  )

  const sendAnswers = useCallback(
    (
      target: { itemId: string; expectedRevision: number },
      body: Pick<AgentJournalQuestionItem, 'questions' | 'freeTextInput'>,
      answers: AgentSessionQuestionAnswer[]
    ): Promise<StructuredAgentSessionMutationResult<AgentSessionPromptResult> | null> => {
      const send = (fields: Record<string, unknown>) =>
        mutate<AgentSessionPromptResult>(
          'agentSession.respondToQuestion',
          'agentSession.respondTo:question',
          { ...target, ...fields }
        )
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
        onSendError('Answer unconfirmed — check chat before retrying')
        return false
      }
      return result.status === 'accepted'
    },
    [onSendError, questionItemId, sendAnswers, stateRef]
  )

  return { respondPermission, respondQuestion }
}

import { useMemo, type RefObject } from 'react'
import type { AgentJournalQuestion } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionPromptResponse } from '../../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import {
  structuredQuestionAnswers,
  structuredQuestionCard
} from '../../../../../shared/native-chat/input/questions/structured-agent-question-card'
import { NativeChatQuestionCard } from './NativeChatQuestionCard'
import { nativeChatQuestionsAskedKey } from './native-chat-question-answer-draft'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_QUESTION_ANSWER_ATTACHMENTS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  useNativeChatQuestionAttachments,
  type NativeChatQuestionAttachments,
  type NativeChatQuestionAttachTo
} from './use-native-chat-question-attachments'

type Props = {
  questions: readonly AgentJournalQuestion[]
  /** This prompt's occurrence in its chat, so a half-made answer survives a released view. */
  memoryKey?: string
  onAnswer: (response: AgentSessionPromptResponse) => void
  onCancel: () => void
  onCollapse?: () => void
  isSubmitting?: boolean
  shouldFocus?: boolean
  takesFocusedKeys?: boolean
  answerInputRef?: RefObject<HTMLTextAreaElement | null>
  joinedAbove?: React.ReactNode
  attachTo?: NativeChatQuestionAttachTo
  collapsed?: boolean
}

export function NativeChatStructuredQuestionCard(props: Props): React.JSX.Element {
  // Probed only while a question is open, so empty and approval slots watch nothing.
  const takesFiles =
    useStructuredAgentSessionHostCapabilityState(
      props.attachTo?.target ?? null,
      AGENT_SESSION_QUESTION_ANSWER_ATTACHMENTS_RUNTIME_CAPABILITY
    ) === 'supported'
  return props.attachTo && takesFiles ? (
    <StructuredQuestionCardWithFiles {...props} attachTo={props.attachTo} />
  ) : (
    <StructuredQuestionCard {...props} />
  )
}

function StructuredQuestionCardWithFiles(
  props: Props & { attachTo: NativeChatQuestionAttachTo }
): React.JSX.Element {
  const attachments = useNativeChatQuestionAttachments({
    memoryKey: props.memoryKey,
    attachTo: props.attachTo,
    disabled: props.isSubmitting === true,
    collapsed: props.collapsed === true
  })
  return <StructuredQuestionCard {...props} attachments={attachments} />
}

function StructuredQuestionCard({
  questions,
  onAnswer,
  onCancel,
  onCollapse,
  isSubmitting,
  shouldFocus,
  takesFocusedKeys,
  answerInputRef,
  memoryKey,
  joinedAbove,
  attachTo,
  attachments
}: Props & { attachments?: NativeChatQuestionAttachments }): React.JSX.Element {
  const card = structuredQuestionCard(questions)
  const asked = useMemo(() => nativeChatQuestionsAskedKey(questions), [questions])
  return (
    <NativeChatQuestionCard
      prompt={card.prompt}
      memoryKey={memoryKey}
      savedAnswer={
        attachTo && memoryKey !== undefined
          ? { sessionId: attachTo.sessionId, promptKey: memoryKey, asked }
          : undefined
      }
      allowOther={card.allowOther}
      freeTextInputs={card.freeTextInputs}
      onAnswer={(selections) => {
        const answers = structuredQuestionAnswers(questions, selections)
        if (answers) {
          onAnswer({ kind: 'answers', answers })
        }
      }}
      onCancel={onCancel}
      onCollapse={onCollapse}
      isSubmitting={isSubmitting}
      shouldFocus={shouldFocus}
      takesFocusedKeys={takesFocusedKeys}
      answerInputRef={answerInputRef}
      joinedAbove={joinedAbove}
      attachments={attachments}
    />
  )
}

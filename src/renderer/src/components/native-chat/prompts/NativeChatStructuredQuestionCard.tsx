import type { RefObject } from 'react'
import type { AgentJournalQuestion } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionPromptResponse } from '../../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import {
  structuredQuestionAnswers,
  structuredQuestionCard
} from '../../../../../shared/native-chat/input/questions/structured-agent-question-card'
import { NativeChatQuestionCard } from './NativeChatQuestionCard'
import { useStructuredAgentSessionHostCapability } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_QUESTION_ANSWER_ATTACHMENTS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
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
  answerInputRef?: RefObject<HTMLTextAreaElement | null>
  joinedAbove?: React.ReactNode
  /** The chat files on the answer go to; files are offered once its host says it takes them. */
  attachTo?: NativeChatQuestionAttachTo & { target: RuntimeClientTarget }
  /** Folded out of view: a drop must not land in an answer no one sees. */
  collapsed?: boolean
}

export function NativeChatStructuredQuestionCard(props: Props): React.JSX.Element {
  return props.attachTo ? (
    <StructuredQuestionCardOnHost {...props} attachTo={props.attachTo} />
  ) : (
    <StructuredQuestionCard {...props} />
  )
}

// Asked only while a question is open, so an empty or approval slot watches no capability.
function StructuredQuestionCardOnHost(
  props: Props & { attachTo: NonNullable<Props['attachTo']> }
): React.JSX.Element {
  const takesFiles = useStructuredAgentSessionHostCapability(
    props.attachTo.target,
    AGENT_SESSION_QUESTION_ANSWER_ATTACHMENTS_RUNTIME_CAPABILITY
  )
  return takesFiles ? (
    <StructuredQuestionCardWithFiles {...props} />
  ) : (
    <StructuredQuestionCard {...props} />
  )
}

function StructuredQuestionCardWithFiles(
  props: Props & { attachTo: NonNullable<Props['attachTo']> }
): React.JSX.Element {
  const attachments = useNativeChatQuestionAttachments({
    memoryKey: props.memoryKey,
    attachTo: props.attachTo,
    disabled: props.isSubmitting === true || props.collapsed === true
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
  answerInputRef,
  memoryKey,
  joinedAbove,
  attachments
}: Props & { attachments?: NativeChatQuestionAttachments }): React.JSX.Element {
  const card = structuredQuestionCard(questions)
  return (
    <NativeChatQuestionCard
      prompt={card.prompt}
      memoryKey={memoryKey}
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
      answerInputRef={answerInputRef}
      joinedAbove={joinedAbove}
      attachments={attachments}
    />
  )
}

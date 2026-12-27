import type { RefObject } from 'react'
import type { AgentJournalQuestion } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionPromptResponse } from '../../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import {
  structuredQuestionAnswers,
  structuredQuestionCard
} from '../../../../../shared/native-chat/input/questions/structured-agent-question-card'
import { NativeChatQuestionCard } from './NativeChatQuestionCard'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import {
  AGENT_SESSION_QUESTION_ANSWER_ATTACHMENTS_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUESTION_ANSWER_NOTES_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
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
  attachTo?: NativeChatQuestionAttachTo
  /** The host answering, where there is no attachTo (a bot group's card). */
  target?: RuntimeClientTarget
  collapsed?: boolean
}

export function NativeChatStructuredQuestionCard(props: Props): React.JSX.Element {
  const target = props.target ?? props.attachTo?.target ?? null
  // Probed only while a question is open, so empty and approval slots watch nothing.
  const takesFiles =
    useStructuredAgentSessionHostCapabilityState(
      props.attachTo?.target ?? null,
      AGENT_SESSION_QUESTION_ANSWER_ATTACHMENTS_RUNTIME_CAPABILITY
    ) === 'supported'
  // An older or unverified host takes a single pick or typed words, never both.
  const takesNote =
    useStructuredAgentSessionHostCapabilityState(
      target,
      AGENT_SESSION_QUESTION_ANSWER_NOTES_RUNTIME_CAPABILITY
    ) === 'supported'
  return props.attachTo && takesFiles ? (
    <StructuredQuestionCardWithFiles
      {...props}
      attachTo={props.attachTo}
      singlePickTakesNote={takesNote}
    />
  ) : (
    <StructuredQuestionCard {...props} singlePickTakesNote={takesNote} />
  )
}

function StructuredQuestionCardWithFiles(
  props: Props & { attachTo: NativeChatQuestionAttachTo; singlePickTakesNote: boolean }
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
  answerInputRef,
  memoryKey,
  joinedAbove,
  attachments,
  singlePickTakesNote
}: Props & {
  attachments?: NativeChatQuestionAttachments
  singlePickTakesNote: boolean
}): React.JSX.Element {
  const card = structuredQuestionCard(questions)
  return (
    <NativeChatQuestionCard
      prompt={card.prompt}
      memoryKey={memoryKey}
      allowOther={card.allowOther}
      singlePickTakesNote={singlePickTakesNote}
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

import type { RefObject } from 'react'
import type { AgentJournalQuestion } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionPromptResponse } from '../../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import {
  structuredQuestionAnswers,
  structuredQuestionCard
} from '../../../../../shared/native-chat/input/questions/structured-agent-question-card'
import { NativeChatQuestionCard } from './NativeChatQuestionCard'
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
  /** Where files on the answer go; absent when the chat's host takes none. */
  attachTo?: NativeChatQuestionAttachTo
}

export function NativeChatStructuredQuestionCard(props: Props): React.JSX.Element {
  return props.attachTo ? (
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
    disabled: props.isSubmitting === true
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

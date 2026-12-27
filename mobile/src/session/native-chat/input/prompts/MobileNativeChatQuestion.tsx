import { MobileNativeChatStructuredAsk } from './MobileNativeChatStructuredAsk'
import { useState } from 'react'
import {
  useMobileNativeChatAskAttachments,
  type MobileNativeChatAskAttachTo
} from './use-mobile-native-chat-ask-attachments'

import { mobileChatQuestionKey, type MobileChatQuestion } from './mobile-native-chat-question'

export function MobileNativeChatQuestion({
  question,
  onAnswer,
  onCancel,
  onCollapse,
  notice,
  autoFocus,
  attachTo
}: {
  question: MobileChatQuestion
  /** The answer is the shared encoding, sent with the prompt it was picked on. */
  onAnswer: (text: string, prompt?: MobileChatQuestion['prompt']) => Promise<boolean>
  onCancel?: (prompt?: NonNullable<MobileChatQuestion['prompt']>) => Promise<boolean>
  // Collapse writes nothing to the agent.
  onCollapse?: () => void
  notice?: string | null
  autoFocus?: boolean
  attachTo?: Omit<MobileNativeChatAskAttachTo, 'scope' | 'shown'> | null
}): React.JSX.Element {
  const cancel = onCancel && (() => onCancel(question.prompt))
  // Picks and step belong to one question: a caller that keeps the card mounted for the next starts fresh.
  const key = mobileChatQuestionKey(question)
  const [step, setStep] = useState(0)
  const files = useMobileNativeChatAskAttachments(
    attachTo && question.prompt
      ? {
          ...attachTo,
          shown: autoFocus,
          scope: `${attachTo.sessionId}:${question.prompt.itemId}:${question.prompt.expectedRevision}`
        }
      : null,
    step,
    question.questions.length
  )
  return (
    <MobileNativeChatStructuredAsk
      key={key}
      questions={question.questions}
      onAnswer={(answers) => onAnswer(answers, question.prompt)}
      onCancel={cancel}
      onCollapse={onCollapse}
      notice={notice}
      autoFocus={autoFocus}
      files={files}
      onStepChange={setStep}
      draftKey={question.draftKey}
    />
  )
}

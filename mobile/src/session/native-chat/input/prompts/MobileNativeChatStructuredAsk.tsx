import type { AgentJournalQuestion } from '#shared/agent-session/journal/agent-session-journal-types'
import { encodeAgentSessionQuestionAnswers } from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import {
  structuredQuestionAnswers,
  structuredQuestionCard
} from '#shared/native-chat/input/questions/structured-agent-question-card'
import { MobileNativeChatAsk } from './MobileNativeChatAsk'
import {
  dropMobileNativeChatPromptDraft,
  useMobileStructuredAskDrafts
} from './mobile-native-chat-prompt-drafts'
import type { MobileNativeChatAskFiles } from './use-mobile-native-chat-ask-attachments'

/** Grouped structured prompts use the terminal ask card, as on desktop. */
export function MobileNativeChatStructuredAsk({
  questions,
  onAnswer,
  onCancel,
  onCollapse,
  notice,
  autoFocus,
  files,
  onStepChange,
  draftKey,
  holdKey
}: {
  questions: readonly AgentJournalQuestion[]
  /** Receives the whole answer set in the shared answer encoding. */
  onAnswer: (encodedAnswers: string) => Promise<boolean>
  onCancel?: () => Promise<boolean>
  onCollapse?: () => void
  notice?: string | null
  autoFocus?: boolean
  files?: MobileNativeChatAskFiles | null
  onStepChange?: (index: number) => void
  /** Where the unsent answer is kept while the card is away or the app is closed. */
  draftKey?: string
  /** The prompt occurrence, so an answer on its way locks the card wherever it is drawn. */
  holdKey?: string
}): React.JSX.Element | null {
  const { drafts, ready } = useMobileStructuredAskDrafts(draftKey, questions)
  if (!ready) {
    return null
  }
  const settle = async (request: Promise<boolean>): Promise<boolean> => {
    const accepted = await request
    if (accepted) {
      dropMobileNativeChatPromptDraft(draftKey)
    }
    return accepted
  }
  return (
    <MobileNativeChatAsk
      {...structuredQuestionCard(questions)}
      questionKeys={questions.map((_, index) => String(index))}
      drafts={drafts}
      onAnswer={async (selections) => {
        const answers = structuredQuestionAnswers(questions, selections)
        return answers ? settle(onAnswer(encodeAgentSessionQuestionAnswers(answers))) : false
      }}
      onCancel={onCancel && (() => settle(onCancel()))}
      onCollapse={onCollapse}
      notice={notice}
      autoFocus={autoFocus}
      files={files}
      onStepChange={onStepChange}
      holdKey={holdKey}
    />
  )
}

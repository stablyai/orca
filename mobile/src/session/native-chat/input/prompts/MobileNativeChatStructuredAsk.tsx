import type { AgentJournalQuestion } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { encodeAgentSessionQuestionAnswers } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-question-answer'
import {
  structuredQuestionAnswers,
  structuredQuestionCard
} from '../../../../../../src/shared/native-chat/input/questions/structured-agent-question-card'
import { MobileNativeChatAsk } from './MobileNativeChatAsk'
import { promptAskDrafts } from './mobile-native-chat-prompt-drafts'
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
  initialStep,
  onStepChange,
  draftKey
}: {
  questions: readonly AgentJournalQuestion[]
  /** Receives the whole answer set in the shared answer encoding. */
  onAnswer: (encodedAnswers: string) => Promise<boolean>
  onCancel?: () => Promise<boolean>
  onCollapse?: () => void
  notice?: string | null
  autoFocus?: boolean
  files?: MobileNativeChatAskFiles | null
  initialStep?: number
  onStepChange?: (index: number) => void
  /** Keeps unsent answers across a remount of this card. */
  draftKey?: string
}): React.JSX.Element {
  return (
    <MobileNativeChatAsk
      {...structuredQuestionCard(questions)}
      questionKeys={
        draftKey === undefined ? undefined : questions.map((_, i) => `${draftKey}:${i}`)
      }
      drafts={draftKey === undefined ? undefined : promptAskDrafts(draftKey)}
      onAnswer={async (selections) => {
        const answers = structuredQuestionAnswers(questions, selections)
        return answers ? onAnswer(encodeAgentSessionQuestionAnswers(answers)) : false
      }}
      onCancel={onCancel}
      onCollapse={onCollapse}
      notice={notice}
      autoFocus={autoFocus}
      files={files}
      initialStep={initialStep}
      onStepChange={onStepChange}
      holdKey={draftKey}
    />
  )
}

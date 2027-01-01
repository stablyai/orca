import type { AgentJournalQuestion } from '#shared/agent-session/journal/agent-session-journal-types'
import { encodeAgentSessionQuestionAnswers } from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import {
  structuredQuestionAnswers,
  structuredQuestionCard
} from '#shared/native-chat/input/questions/structured-agent-question-card'
import { MobileNativeChatAsk } from './MobileNativeChatAsk'
import type { AskDictation } from './MobileNativeChatAskOtherInput'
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
  dictation,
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
  dictation?: AskDictation | null
  onStepChange?: (index: number) => void
  /** Where the unsent answer is kept while the card is away or the app is closed. */
  draftKey?: string
}): React.JSX.Element | null {
  const { drafts, ready, keepLate } = useMobileStructuredAskDrafts(draftKey, questions)
  if (!ready) {
    return null
  }
  const captureAway = dictation?.captureAway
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
      dictation={
        dictation && {
          ...dictation,
          // Words that land after the card closed are kept like typed ones.
          captureAway:
            captureAway &&
            ((...spoken) => {
              const writer = captureAway(...spoken)
              return {
                ...writer,
                insert: (text) => {
                  const landed = writer.insert(text)
                  if (landed && draftKey !== undefined) {
                    keepLate(draftKey)
                  }
                  return landed
                }
              }
            })
        }
      }
      onStepChange={onStepChange}
    />
  )
}

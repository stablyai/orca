import type { RefObject } from 'react'
import {
  KEPT_PROMPT_VIEWS,
  useNativeChatViewState
} from '../pane/ownership/native-chat-view-memory'
import { agentSessionPromptQuestions } from '../../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { structuredQuestionCard } from '../../../../../shared/native-chat/input/questions/structured-agent-question-card'
import { chatApprovalFromJournal } from '../../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { NativeChatApprovalCard } from './NativeChatApprovalCard'
import { NativeChatStructuredQuestionCard } from './NativeChatStructuredQuestionCard'
import { NativeChatPromptStrip } from './NativeChatPromptCollapse'
import {
  NativeChatDockDetachedCardSlot,
  useNativeChatDockJoinedCard
} from '../pane/dock/native-chat-dock-joined-card'
import type { useStructuredPromptResponseHold } from './use-structured-prompt-response-hold'
import type { NativeChatQuestionAttachTo } from './use-native-chat-question-attachments'
import { useStructuredAgentSessionHostCapability } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_QUESTION_ANSWER_ATTACHMENTS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

type PromptResponse = ReturnType<typeof useStructuredPromptResponseHold>
type PromptItem = Parameters<PromptResponse['holds']>[0]

/** The chat's own open prompt in the slot above the message box: an approval or a question card.
 *  Callers key it by prompt revision, so a new question arrives expanded. */
export function NativeChatStructuredPromptCard({
  prompt,
  promptResponse,
  onCancel,
  shouldFocus,
  answerInputRef,
  attachTo
}: {
  prompt: PromptItem | null
  promptResponse: PromptResponse
  onCancel: () => void
  shouldFocus: boolean
  answerInputRef: RefObject<HTMLTextAreaElement | null>
  /** The chat a question's files go to, once its host says it takes them. */
  attachTo?: NativeChatQuestionAttachTo & { target: RuntimeClientTarget }
}): React.JSX.Element | null {
  const joined = useNativeChatDockJoinedCard('prompt')
  const takesFiles = useStructuredAgentSessionHostCapability(
    attachTo?.target ?? LOCAL_TARGET,
    AGENT_SESSION_QUESTION_ANSWER_ATTACHMENTS_RUNTIME_CAPABILITY
  )
  const promptKey = prompt ? `${prompt.itemId}:${prompt.revision}` : undefined
  // Kept with the chat tab: a released chat returns with the question folded if the reader folded it.
  const [collapsed, setCollapsed] = useNativeChatViewState(
    promptKey === undefined ? undefined : `prompt-collapsed:${promptKey}`,
    false,
    KEPT_PROMPT_VIEWS
  )
  if (prompt?.body.kind === 'approval') {
    return (
      <>
        <NativeChatDockDetachedCardSlot card={joined} />
        <NativeChatApprovalCard
          approval={chatApprovalFromJournal(prompt.body)}
          memoryKey={promptKey}
          onChoose={(optionId) => void promptResponse.respond(prompt, { kind: 'option', optionId })}
          isSubmitting={promptResponse.holds(prompt)}
          onCancel={onCancel}
          shouldFocus={shouldFocus}
        />
      </>
    )
  }
  if (prompt?.body.kind === 'question') {
    const questions = agentSessionPromptQuestions(prompt.body)
    // Collapsing only frees transcript room; the composer stays away while the agent waits on the answer.
    return (
      <>
        <div
          data-native-chat-dock-contents
          hidden={collapsed}
          inert={collapsed}
          className="contents"
        >
          <NativeChatStructuredQuestionCard
            questions={questions}
            memoryKey={promptKey}
            onAnswer={(response) => void promptResponse.respond(prompt, response)}
            isSubmitting={promptResponse.holds(prompt)}
            onCancel={onCancel}
            onCollapse={() => setCollapsed(true)}
            shouldFocus={shouldFocus && !collapsed}
            // Detached while collapsed so a paste cannot edit the hidden draft.
            answerInputRef={collapsed ? undefined : answerInputRef}
            joinedAbove={collapsed ? null : joined}
            attachTo={takesFiles ? attachTo : undefined}
          />
        </div>
        {/* No composer follows the strip, so it keeps the card's bottom gutter. */}
        {collapsed ? <NativeChatDockDetachedCardSlot card={joined} /> : null}
        {collapsed ? (
          <div className="shrink-0 bg-chat-pane pb-4">
            <NativeChatPromptStrip
              card={{ kind: 'question', prompt: structuredQuestionCard(questions).prompt }}
              onExpand={() => setCollapsed(false)}
              takeFocus
            />
          </div>
        ) : null}
      </>
    )
  }
  return null
}

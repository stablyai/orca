import type { RefObject } from 'react'
import { Collapse } from '@/components/ui/collapse'
import {
  KEPT_PROMPT_VIEWS,
  useNativeChatViewState
} from '../pane/ownership/native-chat-view-memory'
import { agentSessionPromptQuestions } from '../../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { structuredQuestionCard } from '../../../../../shared/native-chat/input/questions/structured-agent-question-card'
import { chatApprovalFromJournal } from '../../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { sayNativeChatApprovalTranslated } from '@/i18n/native-chat-approval-localized-copy'
import { NativeChatApprovalCard } from './NativeChatApprovalCard'
import { NativeChatStructuredQuestionCard } from './NativeChatStructuredQuestionCard'
import { NativeChatPromptStrip } from './NativeChatPromptCollapse'
import {
  NativeChatDockDetachedCardSlot,
  useNativeChatDockJoinedCard
} from '../pane/dock/native-chat-dock-joined-card'
import type { useStructuredPromptResponseHold } from './use-structured-prompt-response-hold'
import type { NativeChatQuestionAttachTo } from './use-native-chat-question-attachments'
import { useNativeChatApprovalDeclineWords } from './use-native-chat-approval-decline-words'
import type { NativeChatApprovalDeclineReply } from './use-native-chat-approval-decline-words'

type PromptResponse = ReturnType<typeof useStructuredPromptResponseHold>
type PromptItem = Parameters<PromptResponse['holds']>[0]

/** The chat's own open prompt in the slot above the message box: an approval or a question card.
 *  Callers key it by prompt revision, so a new question arrives expanded. */
export function NativeChatStructuredPromptCard({
  prompt,
  promptResponse,
  awaitingAuthority = false,
  onCancel,
  shouldFocus,
  answerInputRef,
  attachTo,
  declineReply
}: {
  prompt: PromptItem | null
  promptResponse: PromptResponse
  /** True while history stands in for the host's first currentRequests answer: keep card mounted, disable actions. */
  awaitingAuthority?: boolean
  declineReply?: NativeChatApprovalDeclineReply
  onCancel: () => void
  shouldFocus: boolean
  answerInputRef: RefObject<HTMLTextAreaElement | null>
  attachTo?: NativeChatQuestionAttachTo
}): React.JSX.Element | null {
  const joined = useNativeChatDockJoinedCard('prompt')
  const declineWords = useNativeChatApprovalDeclineWords(prompt, promptResponse, declineReply)
  const promptKey = prompt ? `${prompt.itemId}:${prompt.revision}` : undefined
  // Kept with the chat tab: a released chat returns with the question folded if the reader folded it.
  const [collapsed, setCollapsed] = useNativeChatViewState(
    promptKey === undefined ? undefined : `prompt-collapsed:${promptKey}`,
    false,
    KEPT_PROMPT_VIEWS
  )
  if (prompt?.body.kind === 'approval') {
    const busy = awaitingAuthority || promptResponse.holds(prompt)
    return (
      <>
        <NativeChatDockDetachedCardSlot card={joined} />
        {/* The dock fit measures the card through the boxless wrappers above it. */}
        <div data-native-chat-dock-contents className="contents">
          <NativeChatApprovalCard
            approval={chatApprovalFromJournal(prompt.body, sayNativeChatApprovalTranslated)}
            memoryKey={promptKey}
            onChoose={(optionId) =>
              awaitingAuthority || void promptResponse.respond(prompt, { kind: 'option', optionId })
            }
            isSubmitting={busy}
            onCancel={awaitingAuthority ? () => {} : onCancel}
            shouldFocus={shouldFocus}
            declineWords={
              declineWords && awaitingAuthority
                ? { ...declineWords, disabled: true, onSend: () => {} }
                : declineWords
            }
          />
        </div>
      </>
    )
  }
  if (prompt?.body.kind === 'question') {
    const questions = agentSessionPromptQuestions(prompt.body)
    // Collapsing only frees transcript room; the composer stays away while the agent waits on the answer.
    return (
      <>
        <div data-native-chat-dock-contents className="contents">
          <Collapse open={!collapsed} keepMounted flexColumn className="min-h-0 shrink">
            <NativeChatStructuredQuestionCard
              questions={questions}
              memoryKey={promptKey}
              onAnswer={(response) =>
                awaitingAuthority || void promptResponse.respond(prompt, response)
              }
              isSubmitting={awaitingAuthority || promptResponse.holds(prompt)}
              onCancel={awaitingAuthority ? () => {} : onCancel}
              onCollapse={() => setCollapsed(true)}
              shouldFocus={shouldFocus && !collapsed}
              // Detached while collapsed so a paste cannot edit the hidden draft.
              answerInputRef={collapsed ? undefined : answerInputRef}
              joinedAbove={collapsed ? null : joined}
              attachTo={attachTo}
              collapsed={collapsed}
            />
          </Collapse>
        </div>
        {/* No composer follows the strip, so it keeps the card's bottom gutter. */}
        <div data-native-chat-dock-contents className="contents">
          <Collapse open={collapsed} className="shrink-0">
            <NativeChatDockDetachedCardSlot card={joined} />
            <div className="shrink-0 bg-chat-pane pb-4">
              <NativeChatPromptStrip
                card={{ kind: 'question', prompt: structuredQuestionCard(questions).prompt }}
                onExpand={() => setCollapsed(false)}
                takeFocus
              />
            </div>
          </Collapse>
        </div>
      </>
    )
  }
  return null
}

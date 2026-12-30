import type {
  AskAnswerSelection,
  NativeChatAnswerSendHooks,
  NativeChatAnswerSource
} from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-answer'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { nativeChatAskDismissKey } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-dismiss-key'
import { MobileNativeChatAsk } from './MobileNativeChatAsk'
import { MobileNativeChatPermission } from './MobileNativeChatPermission'
import { mobileChatPermissionKey, type MobileChatPermission } from './mobile-native-chat-permission'
import {
  type TerminalAskWait,
  dropMobileNativeChatPromptDraft,
  mobileNativeChatAskDrafts,
  mobileNativeChatPromptDraftKey,
  useMobileNativeChatAskCardOccurrence
} from './mobile-native-chat-prompt-drafts'
import { MobileNativeChatQuestion } from './MobileNativeChatQuestion'
import { MobileNativeChatTerminalAsk } from './MobileNativeChatTerminalAsk'
import type { MobileNativeChatCollapsedPrompt } from './MobileNativeChatPromptStrip'
import {
  MobileNativeChatPromptCardHeaderContext,
  type MobileNativeChatPromptCardHeader
} from './MobileNativeChatPromptCardTitle'
import { mobileChatQuestionKey, type MobileChatQuestion } from './mobile-native-chat-question'
import type { MobileNativeChatAskAttachTo } from './use-mobile-native-chat-ask-attachments'
import { MobileNativeChatPromptCardSlot } from './MobileNativeChatPromptCardSlot'

// Keep dismissal in the controller across chat/terminal toggles; the shared resolver already chose the terminal card.
export function MobileNativeChatPromptCard({
  sendSurfaceId,
  sessionId = null,
  ask,
  askPending,
  askSendSource,
  answering = false,
  askKey,
  askWait,
  onDismissAsk,
  onAnswerAsk,
  requiresTerminal = false,
  onAnswerInTerminal,
  onCancelAsk,
  onCancelPrompt,
  onCollapseAsk,
  onCollapsePrompt,
  collapsedPrompt,
  autoFocus = true,
  permission,
  onRespondPermission,
  question,
  onAnswerQuestion,
  questionAttachTo,
  notice,
  asker,
  queue
}: {
  /** The chat's host, workspace and tab. */
  sendSurfaceId?: string
  sessionId?: string | null
  ask?: AskPrompt | null
  askSendSource?: NativeChatAnswerSource
  askPending?: boolean
  // Takes its whole slot: the keyboard is up for its reply, or the subagent drawer already caps it.
  answering?: boolean
  askKey?: string | null
  /** Identifies a repeated question without treating a relay replay as a new wait. */
  askWait?: TerminalAskWait | null
  onDismissAsk?: () => void
  onAnswerAsk?: (
    prompt: AskPrompt,
    selections: AskAnswerSelection[],
    hooks?: NativeChatAnswerSendHooks
  ) => Promise<boolean>
  requiresTerminal?: boolean
  onAnswerInTerminal?: () => void
  onCancelAsk?: () => Promise<boolean>
  onCancelPrompt?: (prompt?: NonNullable<MobileChatPermission['prompt']>) => Promise<boolean>
  onCollapseAsk?: () => void
  onCollapsePrompt?: () => void
  collapsedPrompt?: MobileNativeChatCollapsedPrompt | null
  /** False when the card returns from the drawer, so the keyboard doesn't rise over the chat. */
  autoFocus?: boolean
  permission?: MobileChatPermission | null
  onRespondPermission?: (send: string, words?: string) => Promise<boolean>
  question?: MobileChatQuestion | null
  onAnswerQuestion?: (text: string, prompt?: MobileChatQuestion['prompt']) => Promise<boolean>
  questionAttachTo?: Omit<MobileNativeChatAskAttachTo, 'scope'> | null
  /** Why the last answer didn't go, shown on the card that sent it. */
  notice?: string | null
} & MobileNativeChatPromptCardHeader): React.JSX.Element | null {
  const askDraftKey =
    ask && sendSurfaceId
      ? mobileNativeChatPromptDraftKey(sendSurfaceId, sessionId, nativeChatAskDismissKey(ask))
      : undefined
  const askOccurrence = useMobileNativeChatAskCardOccurrence(askDraftKey, askWait ?? null)
  const card =
    ask && requiresTerminal ? (
      <MobileNativeChatTerminalAsk prompt={ask} onAnswerInTerminal={onAnswerInTerminal} />
    ) : ask ? (
      <MobileNativeChatAsk
        // Two chats can ask the same thing: each card keeps its own answer.
        key={`${sendSurfaceId}\0${askKey ?? 'ask'}\0${askOccurrence}`}
        prompt={ask}
        questionKeys={ask.questions.map((_, index) => String(index))}
        drafts={mobileNativeChatAskDrafts(askDraftKey, askWait)}
        answerPending={askPending}
        answerSendSource={askSendSource}
        onAnswer={async (selections, hooks) => {
          const accepted = (await onAnswerAsk?.(ask, selections, hooks)) ?? false
          if (accepted) {
            dropMobileNativeChatPromptDraft(askDraftKey)
            if (!ask.replyAsMessage) {
              onDismissAsk?.()
            }
          }
          return accepted
        }}
        onCancel={async () => {
          // The agent is not waiting on this card, and Escape would interrupt its turn.
          const accepted = ask.replyAsMessage ? true : ((await onCancelAsk?.()) ?? false)
          if (accepted) {
            dropMobileNativeChatPromptDraft(askDraftKey)
            onDismissAsk?.()
          }
          return accepted
        }}
        onCollapse={onCollapseAsk}
        autoFocus={autoFocus && !collapsedPrompt}
        notice={notice}
      />
    ) : permission ? (
      <MobileNativeChatPermission
        // One card per occurrence, so an in-flight answer keeps its card locked.
        key={mobileChatPermissionKey(permission)}
        permission={permission}
        onRespond={async (send, words) => (await onRespondPermission?.(send, words)) ?? false}
        onCancel={onCancelPrompt}
        onCollapse={onCollapsePrompt}
        onAnswerInTerminal={onAnswerInTerminal}
        notice={notice}
      />
    ) : question ? (
      <MobileNativeChatQuestion
        key={mobileChatQuestionKey(question)}
        question={question}
        onAnswer={async (text, prompt) => (await onAnswerQuestion?.(text, prompt)) ?? false}
        attachTo={questionAttachTo}
        onCancel={onCancelPrompt}
        onCollapse={onCollapsePrompt}
        autoFocus={autoFocus && !collapsedPrompt}
        notice={notice}
      />
    ) : null
  if (card === null) {
    return null
  }
  // Hide without remounting so a collapsed prompt keeps partial selections; the view draws its strip.
  return (
    <MobileNativeChatPromptCardSlot collapsed={Boolean(collapsedPrompt)} answering={answering}>
      <MobileNativeChatPromptCardHeaderContext value={asker || queue ? { asker, queue } : null}>
        {card}
      </MobileNativeChatPromptCardHeaderContext>
    </MobileNativeChatPromptCardSlot>
  )
}

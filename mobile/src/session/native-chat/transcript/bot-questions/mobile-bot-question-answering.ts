// Which question the message box is answering, held by the chat. A card starts it; sending, closing its
// strip or moving to another chat ends it.
import { createContext } from 'react'
import { isTuiAgent } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-config'
import { agentSessionInteractionCommand } from '../../../../../../src/shared/agent-session/options/permissions/agent-session-interaction-mode'
import {
  isLoneStructuredAgentSessionConversationCommand,
  isStructuredAgentSessionGoalCommand,
  prepareStructuredAgentSessionComposerCommand
} from '../../../../../../src/shared/agent-session/view/structured-agent-session-composer'
import type { MobileNativeChatSendIntent } from '../../composer/delivery/mobile-native-chat-send'
import type { MobileBotQuestionTarget } from './mobile-bot-question-send'

export type MobileBotQuestionAnswering = MobileBotQuestionTarget & {
  /** The item's bot, whose notices say when it is answered elsewhere. */
  botId: string | null
  question: string
}

/** Two computers can number their questions alike, so all three name one. */
export const sameMobileBotQuestion = (
  a: MobileBotQuestionTarget,
  b: MobileBotQuestionTarget
): boolean => a.questionId === b.questionId && a.uid === b.uid && a.hostKey === b.hostKey

export type MobileBotQuestionAnsweringControl = {
  answering: MobileBotQuestionAnswering | null
  /** False while a prompt has the message box's place, so a question is answered on its item. */
  boxShown: boolean
  start: (question: MobileBotQuestionAnswering) => void
  /** Ends it if it is this question's. */
  stop: (question: MobileBotQuestionTarget) => void
}

export const MobileBotQuestionAnsweringContext =
  createContext<MobileBotQuestionAnsweringControl | null>(null)

/** A composer Reply is a chat message, never the open question's answer. */
export function isMobileChatReplyIntent(intent: MobileNativeChatSendIntent | undefined): boolean {
  return intent?.originalReplyDraft !== undefined || intent?.replySourceMessageId !== undefined
}

/** Whether a send belongs to the chat even while the box answers a question: one of the chat's commands, a
 *  goal, a Reply to a delivered message, or a message the box doesn't hold (Compact, one queued while offline).
 *  Any other word after a slash, as in `/tmp`, is the answer's. */
export function goesToMobileChat(
  text: string,
  intent: MobileNativeChatSendIntent | undefined,
  agent: string | null | undefined,
  /** A picked skill can share a mode's name; then it is the answer's. */
  picked: readonly { name: string }[] = []
): boolean {
  return (
    isMobileChatReplyIntent(intent) ||
    intent?.queued !== undefined ||
    intent?.goal === true ||
    intent?.usageLimitContinuationOfTurnItemId !== undefined ||
    isLoneStructuredAgentSessionConversationCommand(text) ||
    isStructuredAgentSessionGoalCommand(text) ||
    (isTuiAgent(agent) &&
      (prepareStructuredAgentSessionComposerCommand(agent)(text) ||
        (agentSessionInteractionCommand(agent, text) !== null &&
          !picked.some(({ name }) => text.trim().toLowerCase() === `/${name.toLowerCase()}`))))
  )
}

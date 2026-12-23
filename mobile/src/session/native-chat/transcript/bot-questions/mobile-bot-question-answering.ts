// Which question the message box is answering, held by the chat. A card starts it; sending, closing its
// strip or moving to another chat ends it.
import { createContext } from 'react'
import type { MobileNativeChatSendIntent } from '../../composer/delivery/mobile-native-chat-send'
import type { MobileBotQuestionTarget } from './mobile-bot-question-send'

export type MobileBotQuestionAnswering = MobileBotQuestionTarget & { question: string }

export type MobileBotQuestionAnsweringControl = {
  answering: MobileBotQuestionAnswering | null
  /** False while a prompt has the message box's place, so a question is answered on its item. */
  boxShown: boolean
  start: (question: MobileBotQuestionAnswering) => void
  /** Ends it if it is this question's. */
  stop: (questionId: string) => void
}

export const MobileBotQuestionAnsweringContext =
  createContext<MobileBotQuestionAnsweringControl | null>(null)

/** `/compact`, `/clear`; a path such as `/tmp/x` is words. */
const COMMAND = /^\/([\w-]+)(?=\s|$)/

/** Whether a send belongs to the chat even while the box answers a question: a command, a goal, or a
 *  message the box doesn't hold (Compact, one queued while offline). */
export function goesToMobileChat(
  text: string,
  intent: MobileNativeChatSendIntent | undefined,
  pickedSkills: readonly { name: string }[]
): boolean {
  const command = COMMAND.exec(text)?.[1]
  return (
    intent?.queued !== undefined ||
    intent?.goal === true ||
    intent?.usageLimitContinuationOfTurnItemId !== undefined ||
    (command !== undefined && !pickedSkills.some((skill) => skill.name === command))
  )
}

import { botItemQuestionShape } from '#shared/bots/items/bot-item-ask'
import { botItemQuestionEvent } from '#shared/bots/items/bot-item-question-view'
import type { BotItem } from '#shared/bots/items/bot-items'
import { stripSentImagePromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'

// The list checks the same question for quick replies before rendering its answers.
const bodies = new WeakMap<NonNullable<BotItem['question']>, string>()

/** The ask may be on an older Activity page. Never borrow a replacement question's comment. */
export function botItemAskContext(item: BotItem, askId: string): string {
  const question = item.question
  if (question?.eventId !== askId || !question.decisions?.length) {
    return ''
  }
  const cached = bodies.get(question)
  if (cached !== undefined) {
    return cached
  }
  const shape = botItemQuestionShape(botItemQuestionEvent(item, question).data)
  const body = shape.decisions.length ? shape.body : (question.gist ?? '')
  bodies.set(question, body)
  return body
}

export function askContextPreview(body?: string, imageCount?: number, question?: string): string {
  if (!body) {
    return ''
  }
  const text = (imageCount ? stripSentImagePromptMarkers(body, imageCount) : body).trim()
  return text === question?.trim() ? '' : text
}

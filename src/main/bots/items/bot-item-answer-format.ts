// Pure Slack answer formatting, origin/link matching, and host ID lookup for item_answer admission.
import {
  botItemPickedReplies,
  botItemPicksText,
  botItemQuestionShape,
  botItemQuickReplyText,
  botItemSplitMultiAnswer,
  type BotItemQuickReply
} from '#shared/bots/items/bot-item-ask'
import { botItemAnswersText, botItemNamedAnswers } from '#shared/bots/items/bot-item-answer-lines'
import { botItemCommentFiles } from '#shared/bots/items/bot-item-comment-files'
import {
  BOT_ITEM_LIMITS,
  botItemCommentImages,
  parseBotItemEventId
} from '#shared/bots/items/bot-items'
import type { ConnectorItemAnswerPayload } from '#shared/connectors/connector-item-ask-contract'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { stripSentImagePromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  knownHostInstallationId,
  loadOrCreateHostInstallationId
} from '../../runtime/hosts/platform-probe/host-descriptor'
import type { BotItemSlackIntentRecord, BotItemSlackOrigin } from './bot-item-slack-origin'
import type { BotItemsRemote } from './bot-items-ops'

/** Transactional guard for Slack card answers: enforces exact active cycle, origin, and question. */
export type BotItemSlackAnswerGuard = {
  accountId: string
  hostId: string
  botId: string
  rootChatId: string
  externalId: string
  cycle: number
  askEventId: number
}

export function botItemOriginMatches(
  origin: BotItemSlackOrigin | null,
  expected: Omit<BotItemSlackOrigin, 'source'>
): origin is BotItemSlackOrigin {
  return Boolean(
    origin &&
    origin.accountId === expected.accountId &&
    origin.hostId === expected.hostId &&
    origin.botId === expected.botId &&
    origin.rootChatId === expected.rootChatId &&
    origin.externalId === expected.externalId
  )
}

export function botItemLinkMatchesOrigin(
  link: Pick<ExternalConversationLink, 'source' | 'externalId' | 'bot' | 'muted'> | null,
  origin: BotItemSlackOrigin
): boolean {
  return Boolean(
    link &&
    !link.muted &&
    link.source === origin.source &&
    link.externalId === origin.externalId &&
    link.bot?.kind === 'bot' &&
    link.bot.botId === origin.botId
  )
}

export async function resolveBotItemRuntimeHostId(): Promise<string | null> {
  try {
    const dir = getProfileUserDataPath()
    return knownHostInstallationId(dir) ?? (await loadOrCreateHostInstallationId(dir))
  } catch {
    return null
  }
}

/** The option labels a pick-several answer lists before its typed words. */
function tickedOptions(
  replies: readonly BotItemQuickReply[],
  answer: string,
  imageCount: number
): Set<string> {
  const typed = botItemCommentFiles(stripSentImagePromptMarkers(answer, imageCount)).words.trim()
  // A mark or pill taken from after ", " leaves its comma.
  const labelsIn = (words: string): Set<string> =>
    botItemSplitMultiAnswer(replies, words.trimEnd().replace(/,$/, '')).labels
  const whole = labelsIn(typed)
  const firstLine = typed.split('\n', 1)[0]!.trimEnd()
  // Only such a comma ends a first line of ticks: a label may hold a line break, and so may typed words.
  const beforeMark = firstLine.endsWith(',') ? labelsIn(firstLine) : whole
  return beforeMark.size > whole.size ? beforeMark : whole
}

/** The answer that closed a question, for its Slack card: which options, never typed words. Its
 *  comment comes right before the move that closed it, or before the snooze that ended with it.
 *  Answered in the chat, the intent still names the question itself, and no option is known. */
export async function slackAnswerGiven(
  store: Pick<BotItemsRemote, 'events' | 'eventsBefore'>,
  { itemUid, desiredEvent }: Pick<BotItemSlackIntentRecord, 'itemUid' | 'desiredEvent'>
) {
  const events = await store.eventsBefore(itemUid, desiredEvent + 1, 3)
  if (events.pop()?.kind === 'commented') {
    return { askEventId: desiredEvent, picks: [] }
  }
  const comment = events.findLast((event) => event.kind !== 'unsnoozed')
  const askEventId = parseBotItemEventId(String(comment?.data.answers ?? ''))
  const [question] = askEventId ? await store.events(itemUid, askEventId - 1, 1) : []
  if (!comment || !askEventId || question?.id !== askEventId) {
    return null
  }
  const shape = botItemQuestionShape(question.data)
  const text = String(comment.data.text ?? '')
  const words = shape.decisions.length > 1 ? botItemNamedAnswers(shape, text) : [text]
  const imageCount = botItemCommentImages(comment.data).length
  return {
    askEventId,
    picks: botItemPickedReplies(shape, comment.data).map((picked, at) => {
      const { replies, multi } = shape.decisions[at]!
      // Typed words after a pick-several's ticked options hide them all from the read above.
      const ticked =
        multi && picked.length === 0
          ? tickedOptions(replies, words[at] ?? '', imageCount)
          : new Set(picked.map((reply) => reply.label))
      return replies.flatMap((reply, index) => (ticked.has(reply.label) ? [index] : []))
    })
  }
}

/** Formats a structured or prose Slack answer from the live canonical question on the host. */
export function formatBotItemAnswerText(
  questionData: Record<string, unknown>,
  payload: ConnectorItemAnswerPayload
): string | null {
  const shape = botItemQuestionShape(questionData)
  if (shape.decisions.length === 0) {
    if (
      payload.mode !== 'prose' ||
      typeof questionData.text !== 'string' ||
      questionData.text.trim().length === 0
    ) {
      return null
    }
    const body = payload.text.trim()
    return body.length > 0 && body.length <= BOT_ITEM_LIMITS.text ? body : null
  }
  if (payload.mode !== 'structured' || payload.answers.length !== shape.decisions.length) {
    return null
  }
  const wordsPerDecision: string[] = []
  for (let i = 0; i < shape.decisions.length; i++) {
    const decision = shape.decisions[i]!
    const entry = payload.answers[i]!
    const indices = entry.optionIndices
    const typed = entry.text?.trim() ?? ''
    if (
      new Set(indices).size !== indices.length ||
      indices.some((idx) => !Number.isSafeInteger(idx) || idx < 0 || idx >= decision.replies.length)
    ) {
      return null
    }
    if (decision.replies.length === 0) {
      if (indices.length !== 0 || !typed) {
        return null
      }
      wordsPerDecision.push(typed)
    } else if (decision.multi) {
      if (indices.length === 0 && !typed) {
        return null
      }
      const checked = new Set(indices.map((idx) => decision.replies[idx]!.label))
      wordsPerDecision.push(botItemPicksText(decision.replies, checked, typed || undefined))
    } else if (indices.length === 1 && !typed) {
      const reply = decision.replies[indices[0]!]!
      wordsPerDecision.push(
        shape.decisions.length === 1 ? botItemQuickReplyText(shape, decision, reply) : reply.label
      )
    } else if (indices.length === 0 && typed) {
      wordsPerDecision.push(typed)
    } else {
      return null
    }
  }
  const formatted =
    shape.decisions.length === 1
      ? wordsPerDecision[0]!
      : botItemAnswersText(shape, wordsPerDecision)
  return formatted.trim().length > 0 && formatted.length <= BOT_ITEM_LIMITS.text ? formatted : null
}

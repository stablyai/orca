// Pure formatting and gating for an item's Needs-you Slack origin card: post id, 2-line card text,
// button eligibility, settled text, and origin Slack thread or DM matching.
import { createHash } from 'node:crypto'
import { BOT_ITEM_ASK_LIMITS, botItemQuestionLine } from '../../shared/bots/bot-item-ask'
import { formatBotItemNumber, type BotItem } from '../../shared/bots/bot-items'
import {
  CONNECTOR_REPLY_CHOICE_MAX_CHARS,
  CONNECTOR_REPLY_MAX_CHOICES
} from '../../shared/connector-action-contract'
import type { ConnectorChoiceRef } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { redactLocalPaths } from '../../shared/connectors/slack-local-paths'
import {
  slackPlaceOfConversation,
  slackThreadUrl,
  type SlackPlace
} from '../../shared/connectors/slack-mirror-state'

// Turned off by default until origin-thread matching, deduplication, title linking, and Slack
// answering are reworked.
export const BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED = false

export function botItemQuestionOriginEnabled(deps: { enabled?: boolean }): boolean {
  return deps.enabled ?? BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED
}

const MAX_QUESTION_LINE_CHARS = 140
const MAX_BUTTON_CHOICES = Math.min(BOT_ITEM_ASK_LIMITS.options, CONNECTOR_REPLY_MAX_CHOICES)
// `post-${postId}` must fit connector ref messageId's 128-char cap.
const MAX_POST_ID_CHARS = 123

export type SlackChannelThreadPlace = SlackPlace

export type OriginThread = Pick<
  ExternalConversationLink,
  'source' | 'externalId' | 'sessionId' | 'paneKey' | 'bot' | 'muted' | 'slackPlace'
>

export type AskedItem = Pick<BotItem, 'number' | 'title' | 'question'>

export type BotItemQuestionOriginResolution = 'answered' | 'done' | 'canceled' | 'moved_on'

const singleLine = (text: string): string => text.trim().replace(/\s*\r?\n\s*/g, ' ')

function cutChars(text: string, max: number): string {
  const chars = Array.from(text)
  if (chars.length <= max) {
    return text
  }
  return `${chars
    .slice(0, max - 1)
    .join('')
    .trimEnd()}…`
}

const ITEM_ASK_POST_ID_PREFIX = 'item-ask:'
const ITEM_ASK_HASHED_POST_ID_PREFIX = 'item-ask-'
const POSITIVE_INT = /^[1-9]\d*$/

/** True for any legacy item-ask card postId (valid, malformed, or hashed) so it never falls through to chat. */
export function isBotItemAskChoicePostId(choice: ConnectorChoiceRef | undefined): boolean {
  return Boolean(
    choice &&
    (choice.postId.startsWith(ITEM_ASK_POST_ID_PREFIX) ||
      choice.postId.startsWith(ITEM_ASK_HASHED_POST_ID_PREFIX))
  )
}

export type ParsedBotItemAskChoice = {
  uid: string
  askEventId: number
  index: number
}

/** One post id per item and ask (`item-ask:<uid>:<askEventId>`), carrying the target for presses and edits. */
export function botItemQuestionPostId(itemUid: string, askEventId: number): string {
  const id = `${ITEM_ASK_POST_ID_PREFIX}${itemUid}:${askEventId}`
  if (id.length <= MAX_POST_ID_CHARS) {
    return id
  }
  return `item-ask-${createHash('sha256').update(id).digest('base64url')}`
}

/** Parses `choice` when it targets an item's Needs-you Slack card (`item-ask:<uid>:<askEventId>`). */
export function parseBotItemAskChoice(
  choice: ConnectorChoiceRef | undefined
): ParsedBotItemAskChoice | null {
  if (
    !choice ||
    !Number.isSafeInteger(choice.index) ||
    choice.index < 0 ||
    !choice.postId.startsWith(ITEM_ASK_POST_ID_PREFIX)
  ) {
    return null
  }
  const rest = choice.postId.slice(ITEM_ASK_POST_ID_PREFIX.length)
  const sep = rest.lastIndexOf(':')
  if (sep <= 0) {
    return null
  }
  const uid = rest.slice(0, sep)
  const rawEventId = rest.slice(sep + 1)
  if (!POSITIVE_INT.test(rawEventId)) {
    return null
  }
  const askEventId = Number(rawEventId)
  if (!Number.isSafeInteger(askEventId) || askEventId <= 0) {
    return null
  }
  if (botItemQuestionPostId(uid, askEventId) !== choice.postId) {
    return null
  }
  return { uid, askEventId, index: choice.index }
}

/** Button labels for a single-pick decision with 1–8 unique labels within Slack's 75-char cap. */
export function botItemQuestionChoices(item: Pick<AskedItem, 'question'>): string[] | undefined {
  const decisions = item.question?.decisions ?? []
  if (decisions.length !== 1) {
    return undefined
  }
  const decision = decisions[0]!
  if (
    decision.multi ||
    decision.replies.length === 0 ||
    decision.replies.length > MAX_BUTTON_CHOICES
  ) {
    return undefined
  }
  const labels = decision.replies.map((reply) => redactLocalPaths(reply.label).trim())
  if (
    labels.some((label) => label.length === 0 || label.length > CONNECTOR_REPLY_CHOICE_MAX_CHARS)
  ) {
    return undefined
  }
  if (new Set(labels).size !== labels.length) {
    return undefined
  }
  return labels
}

/** The 2-line Slack card body plus Open in Orca link; `--comment` context and option details stay in Orca. */
export function botItemQuestionCardText(item: AskedItem): string {
  const head = `❓ ${formatBotItemNumber(item.number)} ${singleLine(item.title)}`
  const decisions = item.question?.decisions ?? []
  const firstQuestion = decisions.length > 0 ? botItemQuestionLine(decisions[0]!.question) : ''
  const questionLine = firstQuestion
    ? `${cutChars(firstQuestion, MAX_QUESTION_LINE_CHARS)}${decisions.length > 1 ? ` (+${decisions.length - 1} more)` : ''}`
    : ''
  const link = `[Open in Orca](item:${item.number})`
  return questionLine ? `${head}\n${questionLine}\n${link}` : `${head}\n${link}`
}

/** Replacement line when an open ask is settled in Orca before a Slack button press. */
export function botItemQuestionSettledText(
  item: Pick<BotItem, 'number' | 'title'>,
  resolution: BotItemQuestionOriginResolution
): string {
  const head = `❓ ${formatBotItemNumber(item.number)} ${singleLine(item.title)}`
  switch (resolution) {
    case 'answered':
      return `${head} · ✓ Answered in Orca`
    case 'done':
      return `${head} · ✓ Done`
    case 'canceled':
      return `${head} · Canceled`
    case 'moved_on':
      return `${head} · Moved on`
  }
}

export function slackActionRef(place: SlackChannelThreadPlace, messageId?: string): string {
  const parts = [place.teamId, place.channelId]
  if (messageId !== undefined) {
    parts.push(place.threadTs ?? '', messageId)
  } else if (place.threadTs !== null) {
    parts.push(place.threadTs)
  }
  return ['slack', ...parts.map((part) => encodeURIComponent(part))].join(':')
}

/** The Slack channel thread or DM place a link answers; null for a bare channel or another source. */
export function slackChannelThreadPlace(
  link: Pick<ExternalConversationLink, 'source' | 'externalId' | 'slackPlace'>
): SlackChannelThreadPlace | null {
  return slackPlaceOfConversation(link)
}

/** The Slack thread or DM the item's own chat answers for the item's bot; null posts nothing. A
 *  `startedIn` naming any other place (another thread, another DM, an issue) wins: nothing is posted. */
export function botItemQuestionThread(
  link: OriginThread | null,
  ownerBotId: string,
  startedIn: string | null
): OriginThread | null {
  if (!link || link.muted || link.bot?.kind !== 'bot' || link.bot.botId !== ownerBotId) {
    return null
  }
  if (!slackChannelThreadPlace(link)) {
    return null
  }
  const url = slackThreadUrl(link)
  return !startedIn || startedIn === url ? link : null
}

export function botItemStatusResolution(status: string): BotItemQuestionOriginResolution {
  return status === 'done' ? 'done' : status === 'canceled' ? 'canceled' : 'moved_on'
}

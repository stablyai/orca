// Pure gating, legacy choice postId parsing, and exact Slack origin-thread matching for item asks.
import { createHash } from 'node:crypto'
import type { ConnectorChoiceRef } from '../../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../../shared/connectors/external-conversation-link'
import {
  slackPlaceOfConversation,
  slackThreadUrl,
  type SlackPlace
} from '../../../shared/connectors/slack-mirror-state'

// Default off until the host opts in via Settings -> Experimental (`experimentalSlackQuestionCards`).
export const BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED = false

let readHostSlackQuestionCards: () => boolean = () => BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED

/** Binds the live host setting reader (`experimentalSlackQuestionCards`); defaults to off. */
export function installBotItemSlackQuestionCardsReader(read: () => boolean): void {
  readHostSlackQuestionCards = read
}

export function botItemSlackQuestionCardsEnabled(): boolean {
  return readHostSlackQuestionCards()
}

export function botItemQuestionOriginEnabled(deps: {
  enabled?: boolean | (() => boolean)
}): boolean {
  return typeof deps.enabled === 'function'
    ? deps.enabled()
    : (deps.enabled ?? botItemSlackQuestionCardsEnabled())
}

// `post-${postId}` must fit connector ref messageId's 128-char cap.
const MAX_POST_ID_CHARS = 123

export type SlackChannelThreadPlace = SlackPlace

export type OriginThread = Pick<
  ExternalConversationLink,
  'source' | 'externalId' | 'sessionId' | 'paneKey' | 'bot' | 'muted' | 'slackPlace'
>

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

/** One post id per item and ask (`item-ask:<uid>:<askEventId>`), carrying the target for legacy presses. */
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

/** The Slack thread or DM the item's own chat answers for the item's bot; requires both the link's
 *  Slack URL and `startedIn` to be present and byte-equal. */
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
  return startedIn && url && startedIn === url ? link : null
}

// An item's Needs you, posted once by Orca as a 2-line Slack card (with choice buttons when
// eligible) in the Slack thread or DM its chat answers, and edited in place if settled in Orca first.
import type { Bot } from '../../shared/bot-types'
import { formatBotItemNumber } from '../../shared/bots/bot-items'
import { hostNotSignedIn, type OrcaSignInServer } from '../../shared/bots/host-orca-sign-in'
import type { ConnectorActionResponse } from '../../shared/connector-action-contract'
import {
  CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE,
  CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE,
  cloudConversation,
  type ConnectorCloudFeature
} from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorActionRequest } from '../connector-cloud/connector-actions'
import type { ConnectorResult } from '../connector-cloud/connector-cloud-request'
import type { ConnectorReplyBody } from '../connector-cloud/connector-replies'
import { slackActionArgs } from '../connector-cloud/connector-slack-text'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'
import {
  botItemQuestionCardText,
  botItemQuestionChoices,
  botItemQuestionOriginEnabled,
  botItemQuestionPostId,
  botItemQuestionSettledText,
  botItemQuestionThread,
  botItemStatusResolution,
  slackActionRef,
  slackChannelThreadPlace,
  type AskedItem,
  type BotItemQuestionOriginResolution,
  type OriginThread
} from './bot-item-question-origin-card'

export {
  botItemQuestionCardText,
  botItemQuestionChoices,
  botItemQuestionPostId,
  botItemQuestionSettledText,
  botItemQuestionThread,
  botItemStatusResolution,
  type BotItemQuestionOriginResolution
} from './bot-item-question-origin-card'

const MAX_TRACKED_POSTS = 500
// Refusals no retry lifts, as the leave-thread line reads them.
const NEVER_STATUS = new Set([400, 403, 404, 413, 422])

type AskingBot = Pick<Bot, 'id' | 'paused'> & { notifications: { needsPermission: boolean } }
type AskedRecord = Pick<BotItemRecord, 'uid' | 'chatId' | 'ownerBotId' | 'questionEvent'>

export type PostedOriginAsk = {
  uid: string
  askEventId: number
  postId: string
  botId: string
  ref: string
  number: number
  title: string
}

export type BotItemQuestionOriginDeps = {
  enabled?: boolean
  linkOfChat: (botId: string, chatId: string) => Promise<OriginThread | null>
  reportFact: (uid: string) => Promise<{
    item: Pick<BotItemRecord, 'status' | 'questionEvent'>
    startedIn: string | null
  } | null>
  stillLinked: (thread: OriginThread) => boolean
  runningTurn: (thread: OriginThread) => number | null
  cloudFeatures: () => ReadonlySet<string> | null
  act: (
    request: ConnectorActionRequest,
    proceed: () => boolean
  ) => Promise<ConnectorResult<ConnectorActionResponse>> | null
  reply: (
    body: ConnectorReplyBody,
    proceed: () => boolean
  ) => Promise<ConnectorResult<unknown>> | null
  signedOut: () => boolean
  signInServer?: () => OrcaSignInServer
  note: (botId: string, chatId: string, noteId: string, text: string) => Promise<unknown>
  posted: Map<string, PostedOriginAsk>
  wasPressed?: (uid: string, askEventId: number) => boolean
  now?: () => number
}

export const BOT_ITEM_QUESTION_ORIGIN_COPY = {
  notPosted: (number: number, reason: string) =>
    `Item ${formatBotItemNumber(number)}'s question wasn't posted in the Slack thread: ${reason}.`,
  cloudOff: "Orca Cloud isn't connected",
  refused: 'Slack refused it',
  failed: "Orca Cloud couldn't post it"
}

function rememberPosted(map: Map<string, PostedOriginAsk>, entry: PostedOriginAsk): boolean {
  const existing = map.get(entry.uid)
  if (existing && existing.askEventId > entry.askEventId) {
    return false
  }
  map.delete(entry.uid)
  map.set(entry.uid, entry)
  if (map.size > MAX_TRACKED_POSTS) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
  return true
}

function failureReason(sent: { status: number | null; error?: string | null }): string {
  const refused =
    (sent.status !== null && NEVER_STATUS.has(sent.status)) ||
    sent.error === 'not_this_hosts_thread'
  return refused ? BOT_ITEM_QUESTION_ORIGIN_COPY.refused : BOT_ITEM_QUESTION_ORIGIN_COPY.failed
}

/** After a write that set Needs you, under the owner notice's gate: posts the 2-line card (and
 *  choices when eligible) in the item's Slack thread in the background. A failure leaves one Orca
 *  note, never a later post. */
export function postBotItemQuestionToOrigin(
  deps: BotItemQuestionOriginDeps,
  bot: AskingBot | undefined,
  item: AskedItem,
  record: AskedRecord,
  write: readonly Pick<BotItemEventRecord, 'id' | 'kind' | 'data'>[]
): Promise<void> {
  if (!botItemQuestionOriginEnabled(deps)) {
    return Promise.resolve()
  }
  const asked = write.findLast((event) => event.kind === 'status' && event.data.to === 'needs_you')
  // Only this write's own ask: a later write's question (or the owner's) is never this one's to post.
  const own =
    record.questionEvent === null
      ? item.question === null
      : write.some((event) => event.id === record.questionEvent)
  if (!bot || bot.paused || !bot.notifications.needsPermission || !asked || !own) {
    return Promise.resolve()
  }
  return post(deps, bot.id, item, record, record.questionEvent ?? asked.id).catch(
    (error: unknown) => console.warn('[bots] could not post an item question in its thread', error)
  )
}

async function editPostedOriginAsk(
  deps: Pick<BotItemQuestionOriginDeps, 'act' | 'cloudFeatures' | 'signedOut'>,
  posted: PostedOriginAsk,
  resolution: BotItemQuestionOriginResolution,
  title = posted.title
): Promise<void> {
  const features = deps.cloudFeatures()
  if (deps.signedOut() || !features?.has('actions' satisfies ConnectorCloudFeature)) {
    return
  }
  const clearChoices = features.has(CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE)
  const text = botItemQuestionSettledText({ number: posted.number, title }, resolution)
  await deps
    .act(
      {
        botId: posted.botId,
        verb: 'edit',
        ref: posted.ref,
        args: slackActionArgs({ text, ...(clearChoices ? { clearChoices: true as const } : {}) })
      },
      () => false
    )
    ?.catch((error: unknown) =>
      console.warn('[bots] could not edit a settled item question in its thread', error)
    )
}

/** Best-effort in-place edit when an open ask that was posted to Slack is answered, re-asked, or
 *  moved out of Needs you in Orca. No-ops immediately when no Slack post was sent for that ask. */
export function settleBotItemQuestionOrigin(
  deps: Pick<BotItemQuestionOriginDeps, 'act' | 'cloudFeatures' | 'signedOut' | 'posted'>,
  uid: string,
  previousQuestionEvent: number | null,
  resolution: BotItemQuestionOriginResolution,
  title?: string
): Promise<void> {
  const posted = deps.posted.get(uid)
  if (!posted || (previousQuestionEvent !== null && posted.askEventId !== previousQuestionEvent)) {
    return Promise.resolve()
  }
  // Remove before editing so concurrent settles or failures never repeat or loop.
  deps.posted.delete(uid)
  return editPostedOriginAsk(deps, posted, resolution, title).catch((error: unknown) =>
    console.warn('[bots] could not settle an item question in its thread', error)
  )
}

async function post(
  deps: BotItemQuestionOriginDeps,
  botId: string,
  item: AskedItem,
  record: AskedRecord,
  askEventId: number
): Promise<void> {
  const link = await deps.linkOfChat(botId, record.chatId)
  // Gate on the Slack thread or DM before hitting SQLite for reportFact.
  if (!botItemQuestionThread(link, record.ownerBotId, null)) {
    return
  }
  const owed = async () => {
    const fact = await deps.reportFact(record.uid)
    return fact?.item.status === 'needs_you' && fact.item.questionEvent === record.questionEvent
      ? fact
      : null
  }
  const fact = await owed()
  const thread = botItemQuestionThread(link, record.ownerBotId, fact?.startedIn ?? null)
  const place = thread ? slackChannelThreadPlace(thread) : null
  const conversation = thread && cloudConversation(thread)
  if (!fact || !thread || !place || !conversation || !deps.stillLinked(thread)) {
    return
  }
  const notPosted = async (reason: string) => {
    if (!(await owed())) {
      return
    }
    await deps
      .note(
        botId,
        record.chatId,
        `item-ask-not-posted:${record.uid}:${askEventId}`,
        BOT_ITEM_QUESTION_ORIGIN_COPY.notPosted(item.number, reason)
      )
      .catch((error: unknown) =>
        console.warn('[bots] could not note an unposted item question', error)
      )
  }
  if (deps.signedOut()) {
    const host = hostNotSignedIn(deps.signInServer?.())
    await notPosted(`${host.charAt(0).toLowerCase()}${host.slice(1)}`)
    return
  }
  const postId = botItemQuestionPostId(record.uid, askEventId)
  const text = botItemQuestionCardText(item)
  const features = deps.cloudFeatures()
  const hasActions = features?.has('actions' satisfies ConnectorCloudFeature) === true
  const choices =
    hasActions && features?.has(CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE)
      ? botItemQuestionChoices(item)
      : undefined
  const turnId = deps.runningTurn(thread)

  if (!hasActions) {
    const sent = await deps.reply(
      {
        replyId: postId,
        conversation,
        turnId: turnId ?? (deps.now ?? Date.now)(),
        text,
        turnFor: 'none'
      },
      () => false
    )
    if (!sent) {
      await notPosted(BOT_ITEM_QUESTION_ORIGIN_COPY.cloudOff)
    } else if (!sent.ok) {
      await notPosted(failureReason(sent))
    }
    return
  }

  const request: ConnectorActionRequest = choices
    ? {
        botId,
        verb: 'reply',
        args: slackActionArgs({ postId, text, choices }),
        conversation,
        ...(turnId !== null ? { turnId } : {}),
        turnFor: 'none'
      }
    : {
        botId,
        verb: 'post',
        ref: slackActionRef(place),
        args: slackActionArgs({ postId, text }),
        turnFor: 'none'
      }
  const sent = await deps.act(request, () => false)
  if (!sent) {
    await notPosted(BOT_ITEM_QUESTION_ORIGIN_COPY.cloudOff)
    return
  }
  if (!sent.ok) {
    await notPosted(failureReason(sent))
    return
  }
  const uncertain = !sent.value.ok && sent.value.refusal === 'post_uncertain'
  if (!sent.value.ok && !uncertain) {
    await notPosted(BOT_ITEM_QUESTION_ORIGIN_COPY.refused)
    return
  }
  const entry: PostedOriginAsk = {
    uid: record.uid,
    askEventId,
    postId,
    botId,
    ref: slackActionRef(place, `post-${postId}`),
    number: item.number,
    title: item.title
  }
  const after = await deps.reportFact(record.uid)
  if (
    after &&
    (after.item.status !== 'needs_you' || after.item.questionEvent !== record.questionEvent)
  ) {
    // A Slack button press already settled the card in place; never overwrite it with Answered in Orca.
    if (deps.wasPressed?.(record.uid, askEventId)) {
      return
    }
    const resolution: BotItemQuestionOriginResolution =
      after.item.status === 'working' && after.item.questionEvent === null
        ? 'answered'
        : botItemStatusResolution(after.item.status)
    await editPostedOriginAsk(deps, entry, resolution)
    return
  }
  if (deps.wasPressed?.(record.uid, askEventId)) {
    return
  }
  if (!rememberPosted(deps.posted, entry)) {
    await editPostedOriginAsk(deps, entry, 'moved_on')
  }
}

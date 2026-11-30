// An item's Needs you, posted once by Orca in the Slack thread its chat answers, so whoever started the
// work there hears that the owner is needed. Only the question lines go; the answer stays in Orca.
import { createHash } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import { botItemQuestionLine } from '../../shared/bots/bot-item-ask'
import { formatBotItemNumber, type BotItem } from '../../shared/bots/bot-items'
import {
  hostNotSignedIn,
  orcaCloudNeedsSignIn,
  type OrcaSignInServer
} from '../../shared/bots/host-orca-sign-in'
import { cloudConversation } from '../../shared/connectors/connector-cloud-contract'
import { slackPlaceOf, slackThreadRefOfLink } from '../../shared/connectors/slack-mirror-state'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConnectorResult } from '../connector-cloud/connector-cloud-request'
import type { ConnectorReplyBody } from '../connector-cloud/connector-replies'
import { findLinkForSession } from '../external-conversations/external-conversation-links'
import { writeStructuredAgentSessionOrcaNote } from '../native-chat/agent-session-wire/structured-agent-session-orca-note'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botChatTakingMail } from '../runtime/rpc/methods/bots-chats'
import { requireStructuredHost } from './bot-chat-session'
import { botMailSession } from './bot-mail-chat'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'
import { orcaSignInServer } from './orca-sign-in-server'

// The ask rules cap --ask at a few lines; a body's own first line stands in for none.
const MAX_QUESTION_LINES = 5
// Refusals no retry lifts, as the leave-thread line reads them.
const NEVER_STATUS = new Set([400, 403, 404, 413, 422])

type Thread = Pick<ExternalConversationLink, 'source' | 'externalId' | 'paneKey'>

export type BotItemQuestionOriginDeps = {
  /** The conversation the item's chat (its live session) is bound to; null for none. */
  linkOfChat: (bot: Bot, chatId: string) => Promise<ExternalConversationLink | null>
  /** The item as stored now and where its work started, read just before posting. */
  reportFact: (uid: string) => Promise<{ item: BotItemRecord; startedIn: string | null } | null>
  /** The running turn of the thread's chat, so the line goes with it as `bot reply` does. */
  runningTurn: (thread: Thread) => number | null
  /** Null while no client runs. */
  reply: (body: ConnectorReplyBody) => Promise<ConnectorResult<unknown>> | null
  signedOut: () => boolean
  signInServer?: () => OrcaSignInServer
  /** An Orca note in the chat that takes the item's mail. */
  note: (bot: Bot, chatId: string, noteId: string, text: string) => Promise<unknown>
  now?: () => number
}

export const BOT_ITEM_QUESTION_ORIGIN_COPY = {
  notPosted: (number: number, reason: string) =>
    `Item ${formatBotItemNumber(number)}'s question wasn't posted in the Slack thread: ${reason}.`,
  cloudOff: "Orca Cloud isn't connected",
  refused: 'Slack refused it',
  failed: "Orca Cloud couldn't post it"
}

/** One post per item and ask, however often the write is retried or the host restarts. */
export function botItemQuestionReplyId(itemUid: string, askEventId: number): string {
  const id = `item-ask:${itemUid}:${askEventId}`
  return `item-ask-${createHash('sha256').update(id).digest('base64url')}`
}

/** The line: the item and its question lines only, never the comment's context or attachments. */
export function botItemQuestionOriginText(item: Pick<BotItem, 'number' | 'title' | 'question'>) {
  const decisions = (item.question?.decisions ?? [])
    .map((decision) => botItemQuestionLine(decision.question))
    .filter(Boolean)
  const gist = item.question?.gist ? botItemQuestionLine(item.question.gist) : ''
  const lines = (decisions.length > 0 ? decisions : gist ? [gist] : []).slice(0, MAX_QUESTION_LINES)
  const head = `Needs you · ${formatBotItemNumber(item.number)} ${item.title.trim()}`
  const close = 'Answer on the item in Orca.'
  if (lines.length === 0) {
    return `${head}. ${close}`
  }
  if (lines.length === 1) {
    const line = lines[0]!
    return `${head}: ${line}${/[.?!]$/.test(line) ? '' : '.'} ${close}`
  }
  return [`${head}:`, ...lines.map((line) => `• ${line}`), close].join('\n')
}

/** The Slack channel thread a link answers, as `slack:T:C:ts`; null for a DM or another source. */
function threadRef(link: Pick<ExternalConversationLink, 'source' | 'externalId'>): string | null {
  const place = link.source === 'slack' ? slackPlaceOf(link.externalId) : null
  return place?.threadTs && !place.channelId.startsWith('D')
    ? `slack:${place.teamId}:${place.channelId}:${place.threadTs}`
    : null
}

/** The Slack thread the item's own chat answers for the item's bot; null posts nothing. A
 *  `startedIn` naming another thread wins over the chat: nothing is posted. */
export function botItemQuestionThread(
  link: ExternalConversationLink | null,
  ownerBotId: string,
  startedIn: string | null
): ExternalConversationLink | null {
  if (!link || link.bot?.kind !== 'bot' || link.bot.botId !== ownerBotId) {
    return null
  }
  const ref = threadRef(link)
  const started = startedIn ? slackThreadRefOfLink(startedIn) : null
  return ref && (!started || started === ref) ? link : null
}

/** After a write that set Needs you, under the owner notice's gate: posts the question in the item's
 *  Slack thread in the background. A failure leaves one Orca note, never a later post. */
export function postBotItemQuestionToOrigin(
  deps: BotItemQuestionOriginDeps,
  bot: Bot | undefined,
  item: BotItem,
  record: Pick<BotItemRecord, 'uid' | 'chatId' | 'ownerBotId' | 'questionEvent'>,
  write: readonly BotItemEventRecord[]
): Promise<void> {
  const asked = write.findLast((event) => event.kind === 'status' && event.data.to === 'needs_you')
  if (!bot || bot.paused || !bot.notifications.needsPermission || !asked) {
    return Promise.resolve()
  }
  return post(deps, bot, item, record, asked.id).catch((error: unknown) =>
    console.warn('[bots] could not post an item question in its thread', error)
  )
}

async function post(
  deps: BotItemQuestionOriginDeps,
  bot: Bot,
  item: BotItem,
  record: Pick<BotItemRecord, 'uid' | 'chatId' | 'ownerBotId' | 'questionEvent'>,
  askId: number
): Promise<void> {
  const link = await deps.linkOfChat(bot, record.chatId)
  // Read after the link: an answer or a newer ask meanwhile means this one is no longer owed.
  const fact = await deps.reportFact(record.uid)
  const thread = botItemQuestionThread(link, record.ownerBotId, fact?.startedIn ?? null)
  const conversation = thread && cloudConversation(thread)
  if (
    !thread ||
    !conversation ||
    !fact ||
    fact.item.status !== 'needs_you' ||
    fact.item.questionEvent !== record.questionEvent
  ) {
    return
  }
  const notPosted = (reason: string) =>
    deps
      .note(
        bot,
        record.chatId,
        `item-ask-not-posted:${record.uid}:${askId}`,
        BOT_ITEM_QUESTION_ORIGIN_COPY.notPosted(item.number, reason)
      )
      .catch((error: unknown) =>
        console.warn('[bots] could not note an unposted item question', error)
      )
  if (deps.signedOut()) {
    const host = hostNotSignedIn(deps.signInServer?.())
    await notPosted(`${host.charAt(0).toLowerCase()}${host.slice(1)}`)
    return
  }
  const sent = await deps.reply({
    replyId: botItemQuestionReplyId(record.uid, askId),
    conversation,
    turnId: deps.runningTurn(thread) ?? (deps.now ?? Date.now)(),
    text: botItemQuestionOriginText(item),
    // Orca's own line, on no one's behalf: no bot hears it as a person's request.
    turnFor: 'none'
  })
  if (!sent) {
    await notPosted(BOT_ITEM_QUESTION_ORIGIN_COPY.cloudOff)
  } else if (!sent.ok) {
    const refused =
      (sent.status !== null && NEVER_STATUS.has(sent.status)) ||
      sent.error === 'not_this_hosts_thread'
    await notPosted(
      refused ? BOT_ITEM_QUESTION_ORIGIN_COPY.refused : BOT_ITEM_QUESTION_ORIGIN_COPY.failed
    )
  }
}

export function runtimeBotItemQuestionOrigin(
  runtime: OrcaRuntimeService
): BotItemQuestionOriginDeps {
  return {
    linkOfChat: async (bot, chatId) => {
      // A chat that takes no mail (gone, left, closed) answers no thread.
      const live = await botChatTakingMail(runtime, bot, chatId)
      const store = runtime.requireStore()
      return live ? (findLinkForSession(store, live.sessionId)?.link ?? null) : null
    },
    reportFact: (uid) => runtime.botItems.store().reportFact(uid),
    runningTurn: (thread) =>
      runtime.getExternalConversationSeam()?.replyTarget(thread.paneKey)?.turnId ?? null,
    reply: (body) => runtime.getConnectorCloud()?.reply(body) ?? null,
    signedOut: () => orcaCloudNeedsSignIn(runtime.getConnectorCloud()?.status()),
    signInServer: () => orcaSignInServer(runtime),
    note: async (bot, chatId, noteId, text) =>
      writeStructuredAgentSessionOrcaNote(
        await requireStructuredHost(runtime),
        await botMailSession(runtime, bot, chatId),
        noteId,
        { kind: 'status', text }
      )
  }
}

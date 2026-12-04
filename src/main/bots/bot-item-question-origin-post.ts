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
import { findLink, findLinkForSession } from '../external-conversations/external-conversation-links'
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

type Thread = Pick<
  ExternalConversationLink,
  'source' | 'externalId' | 'sessionId' | 'paneKey' | 'bot' | 'muted'
>
type AskingBot = Pick<Bot, 'id' | 'paused'> & { notifications: { needsPermission: boolean } }
type AskedItem = Pick<BotItem, 'number' | 'title' | 'question'>
type AskedRecord = Pick<BotItemRecord, 'uid' | 'chatId' | 'ownerBotId' | 'questionEvent'>

export type BotItemQuestionOriginDeps = {
  /** The conversation the item's chat (its live session) is bound to; null for none. */
  linkOfChat: (botId: string, chatId: string) => Promise<Thread | null>
  /** The item as stored now and where its work started, read just before posting. */
  reportFact: (uid: string) => Promise<{
    item: Pick<BotItemRecord, 'status' | 'questionEvent'>
    startedIn: string | null
  } | null>
  /** Read as the post goes out: the thread is still this chat's, and the bot hasn't left it. */
  stillLinked: (thread: Thread) => boolean
  /** The running turn of the thread's chat, so the line goes with it as `bot reply` does. */
  runningTurn: (thread: Thread) => number | null
  /** Null while no client runs. `proceed`: asked before each of the client's own retries. */
  reply: (
    body: ConnectorReplyBody,
    proceed: () => boolean
  ) => Promise<ConnectorResult<unknown>> | null
  signedOut: () => boolean
  signInServer?: () => OrcaSignInServer
  /** An Orca note in the chat that takes the item's mail. */
  note: (botId: string, chatId: string, noteId: string, text: string) => Promise<unknown>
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
export function botItemQuestionOriginText(item: AskedItem): string {
  const asks = item.question?.decisions ?? []
  // The comment's first line stands in only for a question with no ask; asks that read as nothing
  // never fall back to the comment's context.
  const lines = (
    asks.length > 0
      ? asks.map((decision) => botItemQuestionLine(decision.question))
      : [botItemQuestionLine(item.question?.gist ?? '')]
  )
    .filter(Boolean)
    .slice(0, MAX_QUESTION_LINES)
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
 *  `startedIn` naming any other place (another thread, an issue, a DM) wins: nothing is posted. */
export function botItemQuestionThread(
  link: Thread | null,
  ownerBotId: string,
  startedIn: string | null
): Thread | null {
  if (!link || link.muted || link.bot?.kind !== 'bot' || link.bot.botId !== ownerBotId) {
    return null
  }
  const ref = threadRef(link)
  const started = startedIn ? slackThreadRefOfLink(startedIn) : null
  return ref && (!startedIn || started === ref) ? link : null
}

/** After a write that set Needs you, under the owner notice's gate: posts the question in the item's
 *  Slack thread in the background. A failure leaves one Orca note, never a later post. */
export function postBotItemQuestionToOrigin(
  deps: BotItemQuestionOriginDeps,
  bot: AskingBot | undefined,
  item: AskedItem,
  record: AskedRecord,
  write: readonly Pick<BotItemEventRecord, 'id' | 'kind' | 'data'>[]
): Promise<void> {
  const asked = write.findLast((event) => event.kind === 'status' && event.data.to === 'needs_you')
  // Only this write's own ask: a later write's question (or the owner's) is never this one's to post.
  const own =
    record.questionEvent === null
      ? item.question === null
      : write.some((event) => event.id === record.questionEvent)
  if (!bot || bot.paused || !bot.notifications.needsPermission || !asked || !own) {
    return Promise.resolve()
  }
  return post(deps, bot.id, item, record, asked.id).catch((error: unknown) =>
    console.warn('[bots] could not post an item question in its thread', error)
  )
}

async function post(
  deps: BotItemQuestionOriginDeps,
  botId: string,
  item: AskedItem,
  record: AskedRecord,
  askId: number
): Promise<void> {
  const link = await deps.linkOfChat(botId, record.chatId)
  // Read after the link: an answer or a newer ask meanwhile means this one is no longer owed.
  const owed = async () => {
    const fact = await deps.reportFact(record.uid)
    return fact?.item.status === 'needs_you' && fact.item.questionEvent === record.questionEvent
      ? fact
      : null
  }
  const fact = await owed()
  const thread = botItemQuestionThread(link, record.ownerBotId, fact?.startedIn ?? null)
  const conversation = thread && cloudConversation(thread)
  // Checked with no wait before the post: an unlink or a leave meanwhile posts nothing.
  if (!fact || !thread || !conversation || !deps.stillLinked(thread)) {
    return
  }
  const notPosted = async (reason: string) => {
    // A question answered or replaced meanwhile is owed no note either.
    if (!(await owed())) {
      return
    }
    await deps
      .note(
        botId,
        record.chatId,
        `item-ask-not-posted:${record.uid}:${askId}`,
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
  const sent = await deps.reply(
    {
      replyId: botItemQuestionReplyId(record.uid, askId),
      conversation,
      turnId: deps.runningTurn(thread) ?? (deps.now ?? Date.now)(),
      text: botItemQuestionOriginText(item),
      // Orca's own line, on no one's behalf: no bot hears it as a person's request.
      turnFor: 'none'
    },
    // One try: a retry after a wait could post a question answered meanwhile.
    () => false
  )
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
    linkOfChat: async (botId, chatId) => {
      const bot = runtime.bots.list().find((entry) => entry.id === botId)
      // A chat that takes no mail (gone, left, closed) answers no thread.
      const live = bot ? await botChatTakingMail(runtime, bot, chatId) : null
      const store = runtime.requireStore()
      return live ? (findLinkForSession(store, live.sessionId)?.link ?? null) : null
    },
    reportFact: (uid) => runtime.botItems.store().reportFact(uid),
    stillLinked: (thread) => {
      const current = findLink(runtime.requireStore(), thread)?.link
      return (
        current?.sessionId === thread.sessionId &&
        current.bot?.kind === thread.bot?.kind &&
        current.bot?.botId === thread.bot?.botId &&
        !current.muted
      )
    },
    runningTurn: (thread) =>
      runtime.getExternalConversationSeam()?.replyTarget(thread.paneKey)?.turnId ?? null,
    reply: (body, proceed) => runtime.getConnectorCloud()?.reply(body, proceed) ?? null,
    signedOut: () => orcaCloudNeedsSignIn(runtime.getConnectorCloud()?.status()),
    signInServer: () => orcaSignInServer(runtime),
    note: async (botId, chatId, noteId, text) => {
      const bot = runtime.bots.list().find((entry) => entry.id === botId)
      if (bot) {
        await writeStructuredAgentSessionOrcaNote(
          await requireStructuredHost(runtime),
          await botMailSession(runtime, bot, chatId),
          noteId,
          { kind: 'status', text }
        )
      }
    }
  }
}

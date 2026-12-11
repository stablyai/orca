// Runtime wiring for posting and settling an item's Needs-you Slack origin card.
import type { BotItemStatus } from '../../shared/bots/bot-items'
import { orcaCloudNeedsSignIn } from '../../shared/bots/host-orca-sign-in'
import { postConnectorAction } from '../connector-cloud/connector-actions'
import { findLink, findLinkForSession } from '../external-conversations/external-conversation-links'
import { writeStructuredAgentSessionOrcaNote } from '../native-chat/agent-session-wire/structured-agent-session-orca-note'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botChatTakingMail } from '../runtime/rpc/methods/bots-chats'
import { requireStructuredHost } from './bot-chat-session'
import { botMailSession } from './bot-mail-chat'
import type { BotItemRecord } from './bot-items-schema'
import { botItemStatusResolution } from './bot-item-question-origin-card'
import {
  settleBotItemQuestionOrigin,
  type BotItemQuestionOriginDeps,
  type PostedOriginAsk
} from './bot-item-question-origin-post'
import { orcaSignInServer } from './orca-sign-in-server'

const postedByRuntime = new WeakMap<OrcaRuntimeService, Map<string, PostedOriginAsk>>()

function runtimePostedMap(runtime: OrcaRuntimeService): Map<string, PostedOriginAsk> {
  let map = postedByRuntime.get(runtime)
  if (!map) {
    map = new Map()
    postedByRuntime.set(runtime, map)
  }
  return map
}

export function runtimeBotItemQuestionOrigin(
  runtime: OrcaRuntimeService
): BotItemQuestionOriginDeps {
  return {
    linkOfChat: async (botId, chatId) => {
      const bot = runtime.bots.list().find((entry) => entry.id === botId)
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
    cloudFeatures: () => runtime.getConnectorCloud()?.cloudFeatures() ?? null,
    act: (request, proceed) => {
      const cloud = runtime.getConnectorCloud()
      return cloud
        ? postConnectorAction(cloud, request, new AbortController().signal, Math.random, proceed)
        : null
    },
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
    },
    posted: runtimePostedMap(runtime)
  }
}

/** Best-effort settle for each Needs-you item moved to another status by the owner. */
export function settleOriginAsksForStatusMove(
  runtime: OrcaRuntimeService,
  items: readonly Pick<BotItemRecord, 'uid' | 'status' | 'questionEvent' | 'title'>[],
  outcomes: readonly { eventId: number | null }[],
  to: BotItemStatus
): void {
  if (to === 'needs_you') {
    return
  }
  const origin = runtimeBotItemQuestionOrigin(runtime)
  const resolution = botItemStatusResolution(to)
  items.forEach((item, index) => {
    if (item.status === 'needs_you' && outcomes[index]?.eventId !== null) {
      void settleBotItemQuestionOrigin(origin, item.uid, item.questionEvent, resolution, item.title)
    }
  })
}

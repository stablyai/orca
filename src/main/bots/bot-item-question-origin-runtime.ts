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
import type { BotItemQuestionOriginDeps, PostedOriginAsk } from './bot-item-question-origin-post'
import { settleBotItemQuestionOrigin } from './bot-item-question-origin-settle'
import { orcaSignInServer } from './orca-sign-in-server'

const ORIGIN_ACT_TIMEOUT_MS = 30_000
const SETTLE_BATCH_CONCURRENCY = 4
const MAX_PRESSED_TOMBSTONES = 500

const postedByRuntime = new WeakMap<OrcaRuntimeService, Map<string, PostedOriginAsk>>()
const pressedByRuntime = new WeakMap<OrcaRuntimeService, Set<string>>()

function runtimePostedMap(runtime: OrcaRuntimeService): Map<string, PostedOriginAsk> {
  let map = postedByRuntime.get(runtime)
  if (!map) {
    map = new Map()
    postedByRuntime.set(runtime, map)
  }
  return map
}

function runtimePressedSet(runtime: OrcaRuntimeService): Set<string> {
  let set = pressedByRuntime.get(runtime)
  if (!set) {
    set = new Set()
    pressedByRuntime.set(runtime, set)
  }
  return set
}

const pressedKey = (uid: string, askEventId: number): string => `${uid}:${askEventId}`

/** Records that `(uid, askEventId)` was settled by a Slack button press so an in-flight post or later
 *  status change does not overwrite the card in place. */
export function markBotItemOriginAskPressed(
  runtime: OrcaRuntimeService,
  uid: string,
  askEventId: number
): void {
  const posted = runtimePostedMap(runtime)
  if (posted.get(uid)?.askEventId === askEventId) {
    posted.delete(uid)
  }
  const pressed = runtimePressedSet(runtime)
  const key = pressedKey(uid, askEventId)
  pressed.delete(key)
  pressed.add(key)
  if (pressed.size > MAX_PRESSED_TOMBSTONES) {
    const oldest = pressed.values().next().value
    if (oldest !== undefined) {
      pressed.delete(oldest)
    }
  }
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
        ? postConnectorAction(
            cloud,
            request,
            AbortSignal.timeout(ORIGIN_ACT_TIMEOUT_MS),
            Math.random,
            proceed
          )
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
    posted: runtimePostedMap(runtime),
    wasPressed: (uid, askEventId) => runtimePressedSet(runtime).has(pressedKey(uid, askEventId))
  }
}

/** Best-effort settle for each Needs-you item moved to another status by the owner, bounded in concurrency. */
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
  const pending = items.flatMap((item, index) => {
    const tracked = outcomes[index]?.eventId !== null ? origin.posted.get(item.uid) : undefined
    return tracked ? [{ uid: item.uid, askEventId: tracked.askEventId, title: item.title }] : []
  })
  if (pending.length === 0) {
    return
  }
  let cursor = 0
  const workers = Math.min(SETTLE_BATCH_CONCURRENCY, pending.length)
  for (let i = 0; i < workers; i++) {
    void (async () => {
      while (cursor < pending.length) {
        const entry = pending[cursor++]!
        await settleBotItemQuestionOrigin(
          origin,
          entry.uid,
          entry.askEventId,
          resolution,
          entry.title
        )
      }
    })()
  }
}

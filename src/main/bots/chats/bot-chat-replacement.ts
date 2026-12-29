// Closing and replacing a bot's Home Chat (`/new` or agent change): active Runs hand over once
// durable; finished Runs unbind cleanly.
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import type { Bot, BotAgent } from '../../../shared/bot-types'
import { botOnSetup } from '../../../shared/bots/settings/bot-agent-setup'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { restoreGoogleSetupCard } from '../../google/google-setup-chat-cards'
import { googleSetupRuns } from '../../google/google-setup-runs'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { sameBotHome, type BotHomeOf } from '../../../shared/bots/chats/bot-home-of'
import type { RuntimeHostPart } from '../../runtime/construction/runtime-host-part'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import {
  canonicalOrcaSessionId,
  createCanonicalOrcaSessionResolver
} from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { mailTakerKey, sessionMailTaker } from '../../runtime/orchestration/db/messages/mail-taker'
import { retireChatRuns } from '../../runtime/orchestration/db/runs/retired-coordinator-runs'
import { currentRunCoordinatorOrcaSessionId } from '../../runtime/orchestration/db/runs/run-coordinator-orca-session'
import { findLinkForSession } from '../../external-conversations/external-conversation-links'
import { claimReplacedChatItemUploads } from '../items/bot-item-attachment-claims'
import {
  carryOpenBotRequests,
  deliverCarriedRequests
} from '../requests/bot-replaced-home-requests'
import { handOverBotChatToHome, isBotHandoverSuppressed } from '../runs/bot-side-chat-handover'

export const closeReplacedBotChat = (runtime: OrcaRuntimeService, sessionId: string) =>
  closeStructuredAgentSessionChild(sessionId, {
    evictedBy: 'bot-chat-replaced',
    runtime,
    skipBotHandover: true
  })

export async function handOverReplacedBotChatRuns(
  runtime: OrcaRuntimeService,
  bot: Bot,
  replacedSessionId: string | null,
  nextSessionId: string,
  homeOf?: BotHomeOf
): Promise<void> {
  if (!replacedSessionId || replacedSessionId === nextSessionId) {
    return
  }
  // Before the handover's notice can start the next chat's first turn.
  await claimReplacedChatItemUploads(
    runtime.parts.bots.botItems,
    bot.id,
    replacedSessionId,
    nextSessionId
  )
  const chatTitle =
    readAgentSessionRecordStore()?.getRecord(replacedSessionId)?.conversationName ?? null
  const carried = isBotHandoverSuppressed(bot.id)
    ? null
    : await carryOpenBotRequests(runtime, bot.id, replacedSessionId, nextSessionId)
  const replacedIds = isOrcaSessionId(replacedSessionId)
    ? [...new Set([canonicalOrcaSessionId(replacedSessionId), replacedSessionId])]
    : []
  const preHandoverDb = runtime.parts.orchestration.getExistingOrchestrationDb()
  const candidateRunIds = preHandoverDb
    ? [
        ...new Set(
          replacedIds.flatMap((orcaSessionId) =>
            preHandoverDb.runs
              .runsBoundToCoordinator({ orcaSessionId, paneKey: null, terminalHandle: null })
              .map((run) => run.id)
          )
        )
      ]
    : []
  const { handedOver, notified } = await handOverBotChatToHome(runtime, bot, {
    sessionIds: [replacedSessionId],
    chatId: replacedSessionId,
    chatTitle,
    reason: 'replaced',
    targetSessionId: nextSessionId,
    ...(homeOf ? { homeOf } : {}),
    ...(carried ? { readRequests: carried.read } : {})
  })
  if (handedOver && candidateRunIds.length > 0 && isOrcaSessionId(nextSessionId)) {
    const db = runtime.parts.orchestration.getExistingOrchestrationDb()
    if (db) {
      const resolveRoot = createCanonicalOrcaSessionResolver(readAgentSessionRecordStore())
      const next = resolveRoot(nextSessionId)
      const movedRunIds = candidateRunIds.filter((runId) => {
        const run = db.runs.getRun(runId)
        return run !== undefined && currentRunCoordinatorOrcaSessionId(run) === next
      })
      const replacedSet = new Set<string>(replacedIds)
      const belongsToReplaced = (sessionId: string): boolean =>
        replacedSet.has(sessionId) ||
        (isOrcaSessionId(sessionId) && replacedSet.has(resolveRoot(sessionId)))
      const matchedSessions = new Set<string>()
      const heldMailboxes = movedRunIds
        .map((runId) => `run:${runId}`)
        .filter((mailbox) => {
          const matched = db.structuredMailSends
            .getStructuredMailSends(mailbox)
            .filter((row) => belongsToReplaced(row.session_id))
          for (const row of matched) {
            matchedSessions.add(row.session_id)
          }
          return matched.length > 0
        })
      if (heldMailboxes.length > 0) {
        const nextTaker = mailTakerKey(sessionMailTaker(nextSessionId))
        const replacedTakers = [
          ...new Set([
            mailTakerKey(sessionMailTaker(replacedSessionId)),
            ...replacedIds.map((id) => `session:${id}`),
            ...[...matchedSessions].map((id) => `session:${id}`)
          ])
        ].filter((taker) => taker !== nextTaker)
        try {
          await runtime.parts.mail.structuredSessionMail.settleMoved(heldMailboxes)
        } catch (error) {
          console.warn("[bots] could not settle the replaced Home Chat's Run cards", error)
        }
        try {
          db.questions.reopenRunQuestions(movedRunIds, replacedTakers)
        } catch (error) {
          console.warn("[bots] could not reopen the replaced Home Chat's Run questions", error)
        }
      }
      for (const runId of movedRunIds) {
        const mailbox = `run:${runId}`
        if (db.inbox.getUndeliveredUnreadMessages(mailbox, ['question'], { limit: 1 }).length > 0) {
          runtime.parts.mail.notifyMessageArrived(mailbox, 'question')
        }
      }
    }
  }
  if (carried) {
    deliverCarriedRequests(runtime, carried, notified)
  }
  // After a handover no Run is bound here; if handover returned early, retire as before.
  retireChatRuns(runtime.parts.orchestration, replacedSessionId)
  if (homeOf) {
    try {
      const runs = googleSetupRuns()
      await runs.load()
      // A failed decision rolls back to the saved run, whose cards still belong in the new Home.
      await runs.load(bot.id).catch(() => undefined)
      const setup = runs.get(bot.id)
      if (setup?.home && sameBotHome(setup.home, homeOf)) {
        restoreGoogleSetupCard(nextSessionId, setup)
      }
    } catch (error) {
      console.warn('[bots] failed to restore Google setup in the new Home', error)
    }
  }
}

/** `/new` and an agent change alike, after the handover carried the open requests: any still here (not
 *  moved, or given back because the new Home could not be handed or told of it) ends, telling its sender. */
export async function dropReplacedChatMail(
  runtime: OrcaRuntimeService,
  botId: string,
  replaced: string | null
): Promise<void> {
  if (replaced) {
    // Loaded here: the request outcomes reach bot groups, which open Chats through this module.
    const { dropUnreadBotRequests } =
      await import('../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome')
    await dropUnreadBotRequests(runtime, botId, 'new-chat', replaced)
  }
}

export function isBotSessionThreadLinked(
  runtime: {
    parts: {
      bots: Partial<Pick<RuntimeBotsPart, 'getExternalConversationSeam'>>
      host: Pick<RuntimeHostPart, 'requireStore'>
    }
  },
  sessionId: string
): boolean {
  if (runtime.parts.bots.getExternalConversationSeam?.()?.linkForSession(sessionId)) {
    return true
  }
  try {
    return Boolean(findLinkForSession(runtime.parts.host.requireStore(), sessionId))
  } catch {
    return false
  }
}

/** The selector native chat resolves a bot's home folder workspace by. */
export function botWorkspaceSelector(bot: Pick<Bot, 'folderWorkspaceId'>): string {
  return `id:${folderWorkspaceKey(bot.folderWorkspaceId)}`
}

/** Stops a bot's conversation and removes its tab; its history stays. */
export const closeBotSession = (
  runtime: OrcaRuntimeService,
  sessionId: string,
  evictedBy: 'bot-take-over-refused' | 'bot-request-refused'
) => closeStructuredAgentSessionChild(sessionId, { evictedBy, runtime })

/** The bot as a chat on `agent` runs it: another agent starts on its own defaults, since the bot's
 *  launch belongs to its agent. */
export function botOnAgent(bot: Bot, agent: BotAgent | undefined): Bot {
  return agent && agent !== bot.agent ? botOnSetup(bot, { agent }) : bot
}

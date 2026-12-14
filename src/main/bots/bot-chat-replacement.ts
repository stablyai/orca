// Closing and replacing a bot's Home Chat (`/new` or agent change): active Runs hand over once
// durable; finished Runs unbind cleanly.
import type { Bot, BotAgent } from '../../shared/bot-types'
import { botOnSetup } from '../../shared/bots/bot-agent-setup'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { BotHomeOf } from '../../shared/bots/bot-home-of'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  closeStructuredAgentSessionChild,
  type StructuredAgentSessionCloseOutcome
} from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { retireChatRuns } from '../runtime/orchestration/db/runs/retired-coordinator-runs'
import { findLinkForSession } from '../external-conversations/external-conversation-links'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { ORCHESTRATION_UNBOUND_RUN_ID } from '../../shared/orchestration/orchestration-rpc-contract'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import { handOverBotChatToHome } from './bot-side-chat-handover'

type Closed = Pick<StructuredAgentSessionCloseOutcome, 'stopped' | 'reason'>

export async function closeReplacedBotChat(
  runtime: OrcaRuntimeService,
  sessionId: string,
  close: (
    id: string,
    opts: { runtime: OrcaRuntimeService; skipBotHandover?: boolean }
  ) => Promise<Closed> = closeStructuredAgentSessionChild
): Promise<Closed> {
  return close(sessionId, { runtime, skipBotHandover: true })
}

/** Unread item mail has no Run, so a Home replacement leaves it addressed to the chat that stopped.
 *  Point it at the new Home and clear the delivery stamp: the old chat's reserve is not delivery. */
export function readdressUnreadItemMail(
  db: OrchestrationDb,
  fromSessionId: string,
  toSessionId: string
): void {
  if (
    !isOrcaSessionId(fromSessionId) ||
    !isOrcaSessionId(toSessionId) ||
    fromSessionId === toSessionId
  ) {
    return
  }
  const from = formatOrcaSessionAddress(fromSessionId)
  const to = formatOrcaSessionAddress(toSessionId)
  const ids = db.db
    .prepare(
      `SELECT id FROM messages INDEXED BY idx_messages_unread_current_inbox
        WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'
          AND from_handle = ? AND type = 'status' AND run_id = ?`
    )
    .all(from, BOT_ITEM_MAIL_SENDER, ORCHESTRATION_UNBOUND_RUN_ID)
    .flatMap((row) => (typeof row.id === 'string' ? [row.id] : []))
  if (ids.length === 0) {
    return
  }
  const listed = JSON.stringify(ids)
  runLifecycleWriteTransaction(db.db, 'readdress_item_mail', () => {
    db.db
      .prepare(
        `DELETE FROM structured_mail_sends WHERE message_id IN (SELECT value FROM json_each(?))`
      )
      .run(listed)
    db.db
      .prepare(
        `UPDATE messages
            SET to_handle = ?, delivered_at = NULL, pointer_enter_pending = 0,
                pointer_pty_id = NULL, pointer_process_incarnation = NULL,
                whole_offer_operation_id = NULL
          WHERE to_handle = ? AND read = 0 AND id IN (SELECT value FROM json_each(?))`
      )
      .run(to, from, listed)
  })
}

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
  const db = runtime.getExistingOrchestrationDb?.() ?? null
  if (db) {
    readdressUnreadItemMail(db, replacedSessionId, nextSessionId)
  }
  const chatTitle =
    readAgentSessionRecordStore()?.getRecord(replacedSessionId)?.conversationName ?? null
  await handOverBotChatToHome(runtime, bot, {
    sessionIds: [replacedSessionId],
    chatId: replacedSessionId,
    chatTitle,
    reason: 'replaced',
    targetSessionId: nextSessionId,
    ...(homeOf ? { homeOf } : {})
  })
  // After a handover no Run is bound here; if handover returned early, retire as before.
  retireChatRuns(runtime, replacedSessionId)
}

/** `/new` and an agent change alike: nothing reads the replaced Chat's unread mail again. */
export async function dropReplacedChatMail(
  runtime: OrcaRuntimeService,
  botId: string,
  replaced: string | null
): Promise<void> {
  if (replaced) {
    // Loaded here: the request outcomes reach bot groups, which open Chats through this module.
    const { dropUnreadBotRequests } =
      await import('../runtime/rpc/methods/orchestration/messaging/bot-request-outcome')
    await dropUnreadBotRequests(runtime, botId, 'new-chat', replaced)
  }
}

export function isBotSessionThreadLinked(
  runtime: Partial<Pick<OrcaRuntimeService, 'getExternalConversationSeam' | 'requireStore'>>,
  sessionId: string
): boolean {
  if (runtime.getExternalConversationSeam?.()?.linkForSession(sessionId)) {
    return true
  }
  try {
    const store = runtime.requireStore?.()
    return Boolean(store && findLinkForSession(store, sessionId))
  } catch {
    return false
  }
}

/** The selector native chat resolves a bot's home folder workspace by. */
export function botWorkspaceSelector(bot: Pick<Bot, 'folderWorkspaceId'>): string {
  return `id:${folderWorkspaceKey(bot.folderWorkspaceId)}`
}

/** Stops a bot's conversation and removes its tab; its history stays. */
export const closeBotSession = (runtime: OrcaRuntimeService, sessionId: string) =>
  closeStructuredAgentSessionChild(sessionId, { runtime })

/** The bot as a chat on `agent` runs it: another agent starts on its own defaults, since the bot's
 *  launch belongs to its agent. */
export function botOnAgent(bot: Bot, agent: BotAgent | undefined): Bot {
  return agent && agent !== bot.agent ? botOnSetup(bot, { agent }) : bot
}

// A paused bot's own chats start no turn and take no orchestration mail; resuming delivers what they held.
import type { Bot } from '#shared/bot-types'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { StructuredSessionMail } from '../../runtime/orchestration/mailbox/routing/structured-session-mail'
import type { BotController } from '../core/bot-controller'
import { loadedBotGroupMemberBotId } from '../groups/bot-group-runtime-registry'
import type { RuntimeKey } from '../../runtime/construction/runtime-key'
import { isBotOwnChat } from './bot-own-chat'
import { botOfSession } from './bot-session-tabs'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'

type BotMailRuntime = RuntimeKey & {
  parts: {
    bots: { records: Pick<BotController, 'list'> }
    orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
  }
}

/** The paused bot `sessionId` is an own chat or group seat of: nothing starts there and its mail waits
 *  unread until the bot is resumed. Workers running in the bot's home go on and keep taking theirs.
 *  `founding` is the record of a chat not saved yet. */
export function pausedBotOfChat(
  runtime: BotMailRuntime,
  sessionId: string,
  founding?: AgentSessionConversationView
): Bot | null {
  const { records } = runtime.parts.bots
  const seatBotId = loadedBotGroupMemberBotId(runtime, sessionId)
  if (seatBotId) {
    return records.list().find((bot) => bot.id === seatBotId && bot.paused) ?? null
  }
  const bot = founding
    ? botOfHomeWorkspace(records.list(), founding.location.workspaceId)
    : botOfSession(records, sessionId)
  if (!bot?.paused) {
    return null
  }
  const store = readAgentSessionRecordStore()
  const record = founding ?? store?.getRecord(sessionId)
  return store &&
    record &&
    isBotOwnChat(record, runtime.parts.orchestration.getOrchestrationDb(), store)
    ? bot
    : null
}

/** On resume a bot's chats and seats take the mail they held as after any busy period: each gets its
 *  idle edge's redrive, and its queue looks again at the cards it walked past. */
export function releaseHeldBotMail(
  runtime: BotMailRuntime & {
    parts: { mail: { structuredSessionMail: Pick<StructuredSessionMail, 'redrive'> } }
  },
  bot: Pick<Bot, 'id'>
): void {
  const store = readAgentSessionRecordStore()
  if (!store) {
    return
  }
  const bots = runtime.parts.bots.records.list()
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const resume = async (record: AgentSessionConversationView) => {
    const { sessionId } = record
    const seat = loadedBotGroupMemberBotId(runtime, sessionId) === bot.id
    if (
      seat ||
      (botOfHomeWorkspace(bots, record.location.workspaceId)?.id === bot.id &&
        isBotOwnChat(record, db, store))
    ) {
      runtime.parts.mail.structuredSessionMail.redrive(sessionId)
      const host = getStructuredAgentSessionHost()
      host?.queued.refresh(sessionId)
      // A seat not open yet runs its waiting posts once opened.
      await (seat && host?.conversation(sessionId))
    }
  }
  for (const record of store.listRecords()) {
    resume(record).catch((error) => console.warn('[bots] could not resume a chat', error))
  }
}

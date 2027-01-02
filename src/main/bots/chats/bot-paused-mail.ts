// A paused or leaving bot's own chats start no turn and take no orchestration mail; resuming delivers what they held.
import type { Bot } from '#shared/bot-types'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotController } from '../core/bot-controller'
import { botGroupRoomMembers, isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { QueuedMessageAdmissionUnavailableError } from '../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import { retryBotGroupWrite } from '../groups/bot-group-write-retry'
import { loadedBotGroupMemberBotId, loadedBotGroups } from '../groups/bot-group-runtime-registry'
import type { RuntimeKey } from '../../runtime/construction/runtime-key'
import { isBotOwnChat } from './bot-own-chat'
import { botOfSession } from './bot-session-tabs'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'

type BotMailRuntime = RuntimeKey & {
  parts: {
    bots: { records: Pick<BotController, 'enabled' | 'list' | 'departures'> }
    orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
  }
}

/** The bot at rest `sessionId` is an own chat or group seat of: it is paused, or is being moved to another
 *  computer. Nothing starts there and its mail waits unread until the bot goes on. Workers running in the bot's home go on and keep taking theirs.
 *  `founding` is the record of a chat not saved yet. */
export function pausedBotOfChat(
  runtime: BotMailRuntime,
  sessionId: string,
  founding?: AgentSessionConversationView
): Bot | null {
  const { records } = runtime.parts.bots
  // Nobody at rest: a busy room store must not hold up anyone's chat.
  const leaving = records.departures.leaving()
  const atRest = records.list().filter((bot) => bot.paused || leaving.has(bot.id))
  if (atRest.length === 0) {
    return null
  }
  const seatBotId = loadedBotGroupMemberBotId(runtime, sessionId)
  if (seatBotId) {
    return atRest.find((bot) => bot.id === seatBotId) ?? null
  }
  const bot = founding
    ? botOfHomeWorkspace(atRest, founding.location.workspaceId)
    : botOfSession({ list: () => atRest }, sessionId)
  if (!bot) {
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

/** With bots off a home is a plain folder with no Resume, so its own chats run, but not another owner's.
 *  Mail and group seats stay held: a room turn can't run then, so a waiting post would fail.
 *  A room store that can't be read now is asked again by the queue, as its own room check is. */
export function chatPaused(
  ...args: Parameters<typeof pausedBotOfChat>
): boolean | 'leaving' | 'unavailable' {
  const [runtime, sessionId] = args
  try {
    const { records } = runtime.parts.bots
    const leaving = records.departures.leaving()
    const isOn = records.enabled() || isBotGroupMemberSession(sessionId)
    const bot = isOn || leaving.size > 0 ? pausedBotOfChat(...args) : null
    if (!bot) {
      return false
    }
    const isMoving = () => records.departures.moving().has(bot.id)
    const isOthers = () => leaving.has(bot.id) && !isMoving()
    return (isOn || isOthers()) && (bot.paused || (isMoving() ? 'leaving' : 'unavailable'))
  } catch (error) {
    throw new QueuedMessageAdmissionUnavailableError(error)
  }
}

/** On resume a bot's chats and seats take the mail they held as after any busy period: each gets its
 *  idle edge's redrive, and its queue looks again at the cards it walked past. */
export function releaseHeldBotMail(runtime: OrcaRuntimeService, bot: Pick<Bot, 'id'>): void {
  const store = readAgentSessionRecordStore()
  if (!store) {
    return
  }
  const bots = runtime.parts.bots.records.list()
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const host = getStructuredAgentSessionHost()
  const resume = (sessionId: string) => {
    runtime.parts.mail.structuredSessionMail.redrive(sessionId)
    host?.queued.refresh(sessionId)
  }
  for (const record of store.listRecords()) {
    if (
      botOfHomeWorkspace(bots, record.location.workspaceId)?.id === bot.id &&
      isBotOwnChat(record, db, store)
    ) {
      resume(record.sessionId)
    }
  }
  const failed = (error: unknown) => console.warn('[bots] could not resume a group seat', error)
  const groups = loadedBotGroups(runtime)
  const resumeSeats = () => {
    for (const { botId, sessionId } of groups!.store.list().flatMap(botGroupRoomMembers).flat()) {
      if (botId === bot.id && store.getRecord(sessionId)) {
        resume(sessionId)
        // A seat not open yet runs its waiting posts once opened.
        host?.conversation(sessionId).catch(failed)
      }
    }
    groups!.resumePending(groups!.ownsDatabase)
  }
  if (groups) {
    retryBotGroupWrite(groups, resumeSeats).catch(failed)
  }
}

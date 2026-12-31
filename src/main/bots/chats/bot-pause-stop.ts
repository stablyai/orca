// Pausing a bot stops what it runs now: each of its chats and group seats by that chat's own Stop.
import type { Bot } from '#shared/bot-types'
import { botGroupRoomMembers } from '#shared/bots/groups/bot-group'
import { envelope } from '../../external-conversations/external-conversation-chat'
import { resumeStructuredQueue } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-pause'
import { structuredAgentSessionConversationFence } from '../../native-chat/agent-session-wire/host/structured-agent-session-provider-child'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { loadedBotGroupMemberBotId, loadedBotGroups } from '../groups/bot-group-runtime-registry'
import { pausedBotOfChat } from './bot-paused-mail'

/** The paused bot whose group seat `sessionId` is: posts waiting there go on when it is resumed. */
export function pausedBotOfSeat(runtime: OrcaRuntimeService, sessionId: string): Bot | null {
  const botId = loadedBotGroupMemberBotId(runtime, sessionId)
  const bots = botId ? runtime.parts.bots.records.list() : []
  return bots.find((bot) => bot.id === botId && bot.paused) ?? null
}

const stopping = new Map<string, Promise<void>>()

/** Resume waits for a Stop still running, so that Stop never ends work begun after it. */
export function botPauseStopped(botId: string): Promise<void> | undefined {
  return stopping.get(botId)
}

/** Workers it started go on; their reports wait. */
export function stopPausedBot(runtime: OrcaRuntimeService, bot: Pick<Bot, 'id'>): Promise<void> {
  const stops = Promise.allSettled([stopping.get(bot.id), stopBotChats(runtime, bot.id)])
    .then(() => {})
    .finally(() => stopping.get(bot.id) === stops && stopping.delete(bot.id))
  stopping.set(bot.id, stops)
  return stops
}

async function stopBotChats(runtime: OrcaRuntimeService, botId: string): Promise<void> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  const open = [...new Set([...host.loadedSessionIds(), ...host.startingSessionIds()])].filter(
    (sessionId) =>
      (pausedBotOfSeat(runtime, sessionId) ?? pausedBotOfChat(runtime, sessionId))?.id === botId
  )
  for (const stop of await Promise.allSettled(open.map((id) => stopChat(host, id)))) {
    if (stop.status === 'rejected') {
      console.warn("[bots] could not stop a paused bot's chat", stop.reason)
    }
  }
}

/** Posts that waited in the bot's group seats go on; its own chats' queues wait for the person. */
export async function resumeBotSeats(runtime: OrcaRuntimeService, botId: string): Promise<void> {
  const host = getStructuredAgentSessionHost()
  const seats = loadedBotGroups(runtime)?.store.list().flatMap(botGroupRoomMembers).flat() ?? []
  for (const seat of seats) {
    if (host && seat.botId === botId && host.deps.store.getRecord(seat.sessionId)) {
      const { journal } = await host.conversation(seat.sessionId)
      // The Stop holds the queue, and no room shows a Resume for it.
      const fence = structuredAgentSessionConversationFence(host.deps.store, seat.sessionId)
      await resumeStructuredQueue(journal, fence)
      host.queued.refresh(seat.sessionId)
    }
  }
}

async function stopChat(host: StructuredAgentSessionHost, sessionId: string): Promise<void> {
  const work = await host.currentWork(sessionId)
  const working = work !== null && (work.working() || work.hasActionablePrompt())
  if (working || host.hasChildWorkOpen(sessionId)) {
    const stops = working ? {} : { scope: 'background-tasks' as const }
    const mutation = envelope(host, { sessionId }, 'agentSession.cancel', stops)
    if (mutation) {
      const stopped = await host.mutations.cancel(
        { callerKey: 'bot-pause' },
        { envelope: mutation, ...stops }
      )
      if (!stopped.ok) {
        throw new Error(stopped.refusal.message)
      }
    }
  }
  // An idle agent can wake itself, as a schedule of its own does.
  await host.releaseIdleSession(sessionId, true)
}

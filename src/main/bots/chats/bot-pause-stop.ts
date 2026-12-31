// Pausing a bot stops what it runs now: each of its chats and group seats by that chat's own Stop.
import type { Bot } from '#shared/bot-types'
import { envelope } from '../../external-conversations/external-conversation-chat'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { loadedBotGroupMemberBotId, loadedBotGroups } from '../groups/bot-group-runtime-registry'
import { pausedBotOfChat } from './bot-paused-mail'

/** Workers it started go on; their reports wait. A Stop that can't be proven says so in its chat. */
export async function stopPausedBot(
  runtime: OrcaRuntimeService,
  bot: Pick<Bot, 'id'>
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  const open = new Set([...host.loadedSessionIds(), ...host.startingSessionIds()])
  const stops = [...open].map(async (sessionId) => {
    if (loadedBotGroupMemberBotId(runtime, sessionId) === bot.id) {
      await stopGroupSeat(runtime, host, sessionId, bot.id)
    } else if (pausedBotOfChat(runtime, sessionId)?.id === bot.id) {
      await stopOwnChat(host, sessionId)
    }
  })
  for (const stop of await Promise.allSettled(stops)) {
    if (stop.status === 'rejected') {
      console.warn("[bots] could not stop a paused bot's chat", stop.reason)
    }
  }
}

async function isWorking(host: StructuredAgentSessionHost, sessionId: string): Promise<boolean> {
  const work = await host.currentWork(sessionId)
  return work !== null && (work.working() || work.hasActionablePrompt())
}

async function stopGroupSeat(
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  sessionId: string,
  botId: string
): Promise<void> {
  const groups = loadedBotGroups(runtime)
  const seat = groups?.store.memberOf(sessionId)
  if (groups && seat && (await isWorking(host, sessionId))) {
    await groups.stop(seat.group.id, botId, seat.threadId)
  }
}

async function stopOwnChat(host: StructuredAgentSessionHost, sessionId: string): Promise<void> {
  const working = await isWorking(host, sessionId)
  if (working || host.hasChildWorkOpen(sessionId)) {
    const stops = working ? {} : { scope: 'background-tasks' as const }
    const mutation = envelope(host, { sessionId }, 'agentSession.cancel', stops)
    if (mutation) {
      await host.mutations.cancel({ callerKey: 'bot-pause' }, { envelope: mutation, ...stops })
    }
  }
  // An idle agent can wake itself, as a schedule of its own does.
  await host.releaseIdleSession(sessionId, true)
}

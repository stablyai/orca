// Pausing a bot stops what it runs now: each of its chats and group seats by that chat's own Stop.
import type { Bot } from '#shared/bot-types'
import { envelope } from '../../external-conversations/external-conversation-chat'
import { BOT_PAUSE_CALLER } from '../../native-chat/agent-session-journal/queued-messages/queued-message-pause'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { pausedBotOfChat } from './bot-paused-mail'

/** Every Stop takes its place in its chat before this returns, so it never ends what is sent after
 *  a Resume. Workers the bot started go on; their reports wait. */
export async function stopPausedBot(
  runtime: OrcaRuntimeService,
  bot: Pick<Bot, 'id'>
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  // Every open chat, as one just waking up has no agent yet; a Stop leaves a chat at rest alone.
  const chats = host.deps.store.listRecords().map(({ sessionId }) => sessionId)
  const open = new Set([...chats.filter(host.hasSession), ...host.startingSessionIds()])
  const stops = [...open].map(async (sessionId) => {
    if (pausedBotOfChat(runtime, sessionId)?.id === bot.id) {
      await stopChat(host, sessionId)
    }
  })
  for (const stop of await Promise.allSettled(stops)) {
    if (stop.status === 'rejected') {
      console.warn("[bots] could not stop a paused bot's chat", stop.reason)
    }
  }
}

async function stopChat(host: StructuredAgentSessionHost, sessionId: string): Promise<void> {
  const caller = { callerKey: BOT_PAUSE_CALLER }
  const cancel = (stops: { scope?: 'background-tasks' }) => {
    const mutation = envelope(host, { sessionId }, 'agentSession.cancel', stops)
    const params = mutation && { envelope: mutation, ...stops }
    return params && host.mutations.cancel(caller, params, { onlyRunning: true })
  }
  // The first leaves a chat at rest alone, whose background work the second ends.
  const [stopped] = await Promise.all([
    cancel({}),
    host.hasChildWorkOpen(sessionId) && cancel({ scope: 'background-tasks' })
  ])
  if (stopped && !stopped.ok) {
    throw new Error(stopped.refusal.message)
  }
  // An idle agent can wake itself, as a schedule of its own does.
  await host.releaseIdleSession(sessionId, true)
}

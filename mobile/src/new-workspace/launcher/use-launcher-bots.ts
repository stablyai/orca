import { useEffect, useMemo, useState } from 'react'
import { agentSessionRowId } from '../../../../src/shared/agent-session/view/structured-agent-session-host-tab-id'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { botSessionStart } from '../../bots/core/bot-sheet-operations'
import { botHomeWorktreeId, hostBotsKey, readHostBots } from '../../bots/core/host-bots-read'
import { useListedHostBots } from '../../bots/core/host-bot-store'
import type { AgentSessionHistoryResult } from '../../../../src/shared/agent-session/agent-session-wire'
import { callAgentSession } from '../../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import { structuredSessionOperationId } from '../../session/native-chat/agent-session/structured-session-operation-id'
import { sendMobileStructuredAgentSessionMessage } from '../../session/native-chat/agent-session/mobile-structured-agent-session-send'
import { agentPromptNotSentMessage } from '../../session/agent-launch/mobile-prompted-agent-launch'
import { seedMobileCreatedChatDraft } from '../../session/native-chat/composer/drafts/mobile-created-chat-draft'
import { translate } from '../../i18n/mobile-i18n'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { lostReplyOrFailure, type LauncherThreadStart } from './start-launcher-thread'

type ListedBots = NonNullable<ReturnType<typeof useListedHostBots>>
export type LauncherBot = ListedBots[number]
const NO_BOTS: readonly LauncherBot[] = []

/** The paired computer's own bots, as something the launcher can talk to instead of an agent. */
export function useLauncherBots(args: {
  enabled: boolean
  client: RpcClient | null
  hostId: string | undefined
}) {
  const { client, enabled, hostId } = args
  const key = enabled && hostId ? hostBotsKey(hostId) : null
  const listed = useListedHostBots(key)
  useEffect(() => {
    if (key && client) {
      // Publishes an empty list where bots are off.
      void readHostBots(client, key)
    }
  }, [client, key])
  const bots = useMemo(() => listed?.filter((bot) => !bot.paused) ?? NO_BOTS, [listed])
  const [pickedId, setPickedId] = useState<string | null>(null)
  const bot = bots.find((candidate) => candidate.id === pickedId) ?? null
  return {
    bots,
    bot,
    /** Whose saved pictures they show. */
    hostKey: args.hostId ? hostBotsKey(args.hostId) : undefined,
    /** The picked bot was paused or removed: its message must not go to a coding agent instead. */
    missing: pickedId !== null && listed !== undefined && bot === null,
    pick: setPickedId
  }
}

/** Opens a new chat with the bot and says what was typed. */
export async function startLauncherBotChat(args: {
  client: RpcClient
  hostId: string
  bot: LauncherBot
  text: string
}): Promise<LauncherThreadStart> {
  const { bot, client, hostId } = args
  const text = args.text.trim()
  let sessionId: string
  try {
    const reply = await botSessionStart.request(
      client,
      { botId: bot.id },
      { failWhenDisconnected: true }
    )
    sessionId = botSessionStart.interpret(reply).sessionId
  } catch (error) {
    return lostReplyOrFailure(
      error,
      translate(
        'session.chatForkFeedback.mayHaveOpened',
        '{{agentName}} may have opened. Reconnect and check open tabs on the host before retrying.',
        { agentName: bot.name }
      )
    )
  }
  const worktreeId = botHomeWorktreeId(bot)
  const chatTabId = agentSessionRowId(sessionId, undefined)
  const problem = text ? await sendFirstMessage(client, sessionId, text) : null
  if (problem !== null) {
    // Kept in that chat, since it may not have arrived.
    await seedMobileCreatedChatDraft(hostId, worktreeId, chatTabId, text)
  }
  return {
    kind: 'started',
    // Sent, or that chat's draft now.
    promptSent: true,
    thread: {
      worktreeId,
      name: bot.name,
      paneKey: chatPaneKey(sessionId),
      ...(problem ? { warning: problem } : {})
    }
  }
}

/** Null once the bot has it; otherwise why it is not known to. */
async function sendFirstMessage(
  client: RpcClient,
  sessionId: string,
  text: string
): Promise<string | null> {
  let problem = agentPromptNotSentMessage()
  try {
    const history = await callAgentSession<AgentSessionHistoryResult>(
      client,
      'agentSession.history',
      { sessionId, direction: 'tail', limit: 1 }
    )
    const fence = history.page.fence ?? (history.ok ? undefined : history.fence)
    if (typeof fence !== 'number') {
      return problem
    }
    const outcome = await sendMobileStructuredAgentSessionMessage({
      client,
      sessionId,
      expectedRuntimeFence: fence,
      text,
      attachments: [],
      clientMessageId: structuredSessionOperationId(),
      onError: (message) => {
        problem = message
      }
    })
    if (outcome === 'unknown') {
      return translate(
        'session.writeNotice.sendOutcomeLost',
        "Orca couldn't confirm your message reached the agent. Check the chat, then send it again if needed."
      )
    }
    return outcome === 'rejected' ? problem : null
  } catch {
    return problem
  }
}

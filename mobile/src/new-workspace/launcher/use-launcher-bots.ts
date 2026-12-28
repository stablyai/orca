import { useEffect, useMemo, useState } from 'react'
import { agentSessionRowId } from '../../../../src/shared/agent-session/view/structured-agent-session-host-tab-id'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { botSessionStart } from '../../bots/core/bot-sheet-operations'
import { botHomeWorktreeId, hostBotsKey, readHostBots } from '../../bots/core/host-bots-read'
import { useAllListedHostBots, useListedHostBots } from '../../bots/core/host-bot-store'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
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
export type LauncherBot = {
  /** Two computers can each have a bot with the same id. */
  key: string
  name: string
  bot: ListedBots[number]
  hostKey: string
  executionHost: ExecutionHostId
  /** The server it runs on; undefined on the paired computer. */
  computer: string | undefined
}

export const launcherBotFullName = ({ name, computer }: LauncherBot): string =>
  [name, computer].filter(Boolean).join(', ')

function botsOn(
  listed: ListedBots | undefined,
  place: Pick<LauncherBot, 'hostKey' | 'executionHost' | 'computer'>
): LauncherBot[] {
  return (listed ?? []).map((bot) => ({
    ...place,
    key: `${place.hostKey}\n${bot.id}`,
    name: bot.name,
    bot
  }))
}

/** The bots of the paired computer and of the servers it reaches, as something the launcher can talk to instead of an agent. */
export function useLauncherBots(args: {
  enabled: boolean
  client: RpcClient | null
  hostId: string | undefined
  serverClients: ReadonlyMap<ExecutionHostId, RpcClient> | undefined
  hostLabelById: ReadonlyMap<ExecutionHostId, string> | undefined
}) {
  const { client, enabled, hostId, serverClients, hostLabelById } = args
  const key = enabled && hostId ? hostBotsKey(hostId) : null
  const listed = useListedHostBots(key)
  const onServers = useAllListedHostBots(key !== null && !!serverClients?.size)
  useEffect(() => {
    if (key && client) {
      // Publishes an empty list where bots are off.
      void readHostBots(client, key)
    }
  }, [client, key])
  useEffect(() => {
    if (key && hostId) {
      serverClients?.forEach((server, id) => void readHostBots(server, hostBotsKey(hostId, id)))
    }
  }, [hostId, key, serverClients])
  const bots = useMemo(() => {
    if (!key || !hostId) {
      return []
    }
    const all = botsOn(listed, {
      hostKey: key,
      executionHost: LOCAL_EXECUTION_HOST_ID,
      computer: undefined
    })
    for (const executionHost of serverClients?.keys() ?? []) {
      const hostKey = hostBotsKey(hostId, executionHost)
      all.push(
        ...botsOn(onServers.get(hostKey), {
          hostKey,
          executionHost,
          computer: hostLabelById?.get(executionHost) ?? executionHost
        })
      )
    }
    // Paused ones can still be written to, after those that work.
    return all.sort((a, b) => Number(a.bot.paused) - Number(b.bot.paused))
  }, [hostId, hostLabelById, key, listed, onServers, serverClients])
  const [pickedKey, setPickedKey] = useState<string | null>(null)
  const bot = bots.find((candidate) => candidate.key === pickedKey) ?? null
  return {
    bots,
    bot,
    /** Stays set when that bot goes away, until something else is picked. */
    pickedKey,
    /** The picked bot was removed: its message must not go to a coding agent instead. */
    missing: pickedKey !== null && listed !== undefined && bot === null,
    pick: setPickedKey
  }
}

/** Opens a new chat with the bot and says what was typed. */
export async function startLauncherBotChat(args: {
  /** The bot's own computer. */
  client: RpcClient
  hostId: string
  bot: LauncherBot['bot']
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

import {
  normalizeCustomAcpAgents,
  resolveCustomAcpAgentSelector
} from '#shared/acp/custom-acp-agents'
import { isBotAgent, type BotAgent } from '#shared/bot-types'
import { isBuiltInBotAgent, unknownBotAgentRefusal } from '#shared/bots/core/bot-agents'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

async function readCustomAcpAgents(client: Pick<RuntimeClient, 'call'>, agent: string) {
  try {
    return normalizeCustomAcpAgents(
      (await client.call('settings.get')).result.settings.customAcpAgents
    )
  } catch (error) {
    // A teammate may change a shared bot but not read settings; the host checks an ID itself.
    if (isBotAgent(agent)) {
      return []
    }
    throw error
  }
}

/** The ID behind `--agent`, which also takes a custom ACP agent's name as `agent launch` does. Null
 *  `client`: the bot runs on a server whose agents this host doesn't know. */
export async function resolveBotAgentId(
  client: Pick<RuntimeClient, 'call'> | null,
  agent: string
): Promise<BotAgent> {
  if (isBuiltInBotAgent(agent)) {
    return agent
  }
  const custom = client ? await readCustomAcpAgents(client, agent) : []
  const match = resolveCustomAcpAgentSelector(custom, agent)
  if (match.ok) {
    return match.entry.id
  }
  // The host refuses a well-formed ID it doesn't know.
  if (!match.ambiguous && isBotAgent(agent)) {
    return agent
  }
  throw new RuntimeClientError(
    'invalid_argument',
    (!match.ambiguous && unknownBotAgentRefusal(agent, custom)) || match.error
  )
}

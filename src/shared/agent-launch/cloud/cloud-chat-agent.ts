import type { TuiAgent } from '../catalog/tui-agent'

/** Agents whose chats run in the vendor's own cloud. Each is its own chat provider, since a chat's
 *  saved handle names one; people only see the agent it belongs to, marked as cloud. */
export type CloudChatAgent = 'claude-cloud' | 'codex-cloud'

const LOCAL_AGENT_BY_CLOUD_AGENT = {
  'claude-cloud': 'claude',
  'codex-cloud': 'codex'
} as const satisfies Record<CloudChatAgent, TuiAgent>

const CLOUD_CHAT_AGENTS: readonly CloudChatAgent[] = ['claude-cloud', 'codex-cloud']

export function isCloudChatAgent(agent: string): agent is CloudChatAgent {
  return Object.hasOwn(LOCAL_AGENT_BY_CLOUD_AGENT, agent)
}

/** The agent that runs the same chats in its vendor's cloud, if Orca can start them there. */
export function cloudChatAgentFor(agent: string): CloudChatAgent | null {
  return CLOUD_CHAT_AGENTS.find((id) => LOCAL_AGENT_BY_CLOUD_AGENT[id] === agent) ?? null
}

/** The agent whose Command, environment, account and name a chat uses: a cloud chat's are those of
 *  the agent it belongs to. */
export function agentWithLocalSettings(agent: TuiAgent | CloudChatAgent): TuiAgent {
  return isCloudChatAgent(agent) ? LOCAL_AGENT_BY_CLOUD_AGENT[agent] : agent
}

/** The same for an id that may name no agent of this build. */
export function launchSettingsAgent(agent: string): string {
  return isCloudChatAgent(agent) ? LOCAL_AGENT_BY_CLOUD_AGENT[agent] : agent
}

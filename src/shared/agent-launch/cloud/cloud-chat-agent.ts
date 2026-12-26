import type { TuiAgent } from '../catalog/tui-agent'

/** What Orca knows about a vendor's cloud before it runs anything there. The host adds how to start
 *  it in `cloud-chat-bridge-vendors.ts` and `cloud-chat-launch-specs.ts`. */
export type CloudChatProvider = {
  /** The agent on this computer it belongs to. */
  localAgent: TuiAgent
  label: string
  /** Changes made there can come back as a branch or pull request, not only as text. */
  returnsChanges: boolean
  /** Its CLI can stop a running turn. */
  stopsTurns: boolean
}

/** Agents whose chats run in the vendor's own cloud. Each is its own chat provider, since a chat's
 *  saved handle names one; people only see the agent it belongs to, marked as cloud. */
const CLOUD_CHAT_PROVIDERS = {
  'claude-cloud': {
    localAgent: 'claude',
    label: 'Claude Cloud',
    returnsChanges: true,
    stopsTurns: false
  },
  // It edits its own copy, but its pushes are refused and the CLI can't fetch the diff.
  'codex-cloud': {
    localAgent: 'codex',
    label: 'Codex Cloud',
    returnsChanges: false,
    stopsTurns: true
  }
} as const satisfies Record<string, CloudChatProvider>

export type CloudChatAgent = keyof typeof CLOUD_CHAT_PROVIDERS

export function isCloudChatAgent(agent: string): agent is CloudChatAgent {
  return Object.hasOwn(CLOUD_CHAT_PROVIDERS, agent)
}

export const CLOUD_CHAT_AGENTS: readonly CloudChatAgent[] =
  Object.keys(CLOUD_CHAT_PROVIDERS).filter(isCloudChatAgent)

export function cloudChatProvider(agent: CloudChatAgent): CloudChatProvider {
  return CLOUD_CHAT_PROVIDERS[agent]
}

/** The agent that runs the same chats in its vendor's cloud, if Orca can start them there. */
export function cloudChatAgentFor(agent: string): CloudChatAgent | null {
  return CLOUD_CHAT_AGENTS.find((id) => CLOUD_CHAT_PROVIDERS[id].localAgent === agent) ?? null
}

/** The agent whose Command, environment, account and name a chat uses: a cloud chat's are those of
 *  the agent it belongs to. */
export function agentWithLocalSettings(agent: TuiAgent | CloudChatAgent): TuiAgent {
  return isCloudChatAgent(agent) ? CLOUD_CHAT_PROVIDERS[agent].localAgent : agent
}

/** The same for an id that may name no agent of this build. */
export function launchSettingsAgent(agent: string): string {
  return isCloudChatAgent(agent) ? CLOUD_CHAT_PROVIDERS[agent].localAgent : agent
}

// The host answers agentCliUpdate.check and agentCliUpdate.run.
export const AGENT_CLI_UPDATE_RUNTIME_CAPABILITY = 'agent-cli-update.v1' as const
export const AGENT_CLI_UPDATE_VERIFICATION_CAPABILITY = 'agent-cli-update.verified.v1' as const
// The host lets phones call agentCliUpdate.check and agentCliUpdate.run; older hosts refuse phones them.
export const AGENT_CLI_UPDATE_MOBILE_RUNTIME_CAPABILITY = 'agent-cli-update.mobile.v1' as const

/** Every agent whose own CLI a native chat runs. */
export const AGENT_CLI_UPDATE_AGENTS = [
  'claude',
  'codex',
  'grok',
  'opencode',
  'opencode2',
  'omp',
  'copilot',
  'kimi',
  'cursor',
  'hermes',
  'goose',
  'aug',
  'kilo',
  'mimo-code',
  'qwen-code',
  'devin',
  'codebuddy',
  'antigravity'
] as const
export type AgentCliUpdateAgent = (typeof AGENT_CLI_UPDATE_AGENTS)[number]

/** What a check without `agents` answers, so clients that predate the list never see an agent they can't name. */
export const LEGACY_AGENT_CLI_UPDATE_AGENTS: readonly AgentCliUpdateAgent[] = ['claude', 'codex']

export function isAgentCliUpdateAgent(agent: string): agent is AgentCliUpdateAgent {
  return AGENT_CLI_UPDATE_AGENTS.some((known) => known === agent)
}

/** A model on Orca's list that the installed CLI is too old to offer. */
export type AgentCliModelRequirement = {
  /** As the CLI lists it once supported. */
  id: string
  name: string
  minVersion: string
}

/** The user's own CLI on a host, with a newer release out; Orca's own copies never appear here. */
export type AgentCliUpdate = {
  agent: AgentCliUpdateAgent
  installedVersion: string
  latestVersion: string
  /** What Update runs, or, when `runnable` is false, what the user runs themselves. */
  command: string
  runnable: boolean
  /** Newest first, each brought by the latest release; absent from hosts that predate it. */
  models?: AgentCliModelRequirement[]
}

export type AgentCliUpdateRunResult =
  | { ok: true; verifiedVersion?: string }
  /** `command` is set once Orca ran one; absent when nothing ran or the host predates it. */
  | { ok: false; output: string; command?: string; blocked?: true }

/**
 * `agentCliUpdate.check`'s answer. `current` (absent from older hosts) names agents read at their latest
 * release; `verifiedVersions` answers a `verify` request with versions read fresh after an update.
 */
export type AgentCliUpdateCheckResult = {
  updates: AgentCliUpdate[]
  current?: AgentCliUpdateAgent[]
  verifiedVersions?: Partial<Record<AgentCliUpdateAgent, string>>
  /** The host's owner turned its CLI update checks off, so it read nothing. */
  disabled?: true
}

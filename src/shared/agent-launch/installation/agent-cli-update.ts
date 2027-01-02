export const AGENT_CLI_UPDATE_CHAT_RUNTIME_CAPABILITY = 'agent-cli-update.chat.v1' as const
// The host answers agentCliUpdate.check and agentCliUpdate.run.
export const AGENT_CLI_UPDATE_RUNTIME_CAPABILITY = 'agent-cli-update.v1' as const
// The host lets phones call agentCliUpdate.check and agentCliUpdate.run; older hosts refuse phones them.
export const AGENT_CLI_UPDATE_MOBILE_RUNTIME_CAPABILITY = 'agent-cli-update.mobile.v1' as const
// Phones that re-check on agentCliUpdateFinished; older phones expect agentCliUpdate.check to wait for a running update.
export const AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY =
  'agent-cli-update.finish-event.v1' as const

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
  'antigravity',
  'dsh'
] as const
export type AgentCliUpdateAgent = (typeof AGENT_CLI_UPDATE_AGENTS)[number]

/** What a check without `agents` answers, so clients that predate the list never see an agent they can't name. */
export const LEGACY_AGENT_CLI_UPDATE_AGENTS: readonly AgentCliUpdateAgent[] = ['claude', 'codex']

/** The CLIs whose models can need a newer version. */
export const AGENT_CLI_MODEL_REQUIREMENT_AGENTS = ['claude', 'codex'] as const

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
  /** What Update runs; for manual rows, the command or update page URL, or `message` again for a client that predates it. */
  command: string
  /** Why no update command applies. */
  message?: string
  runnable: boolean
  /** Newest first, each brought by the latest release; absent from hosts that predate it. */
  models?: AgentCliModelRequirement[]
  /** Auto-update is on without being chosen, and choosing it would let Orca install this; absent from older hosts. */
  automaticOnceChosen?: true
}

/** What the user does for an update Orca can't run: run a command, open a page, or read why neither applies. */
export type AgentCliManualUpdate = { command: string } | { url: string } | { message: string }

export function agentCliManualUpdate(update: AgentCliUpdate): AgentCliManualUpdate | null {
  if (update.runnable) {
    return null
  }
  if (update.message) {
    return { message: update.message }
  }
  return /^https?:\/\/\S+$/i.test(update.command)
    ? { url: update.command }
    : { command: update.command }
}

/** Which exact span of diagnostic output is Orca's own stop reason, not the updater's text. */
export type AgentCliUpdateStopReason = { code: string; offset: number }

export type AgentCliUpdateRunResult =
  /** `version` is the one installed after it; absent when unread or the host predates it. */
  | { ok: true; version?: string }
  /** `command` is set once Orca ran one; absent when nothing ran or the host predates it. */
  | {
      ok: false
      output: string
      stopReason?: AgentCliUpdateStopReason
      command?: string
      /** The release the update aimed for; absent when unread or the host predates it. */
      latestVersion?: string
    }

/** Models on Orca's list that even the newest release on this install channel does not yet bring. */
export type AgentCliChannelLag = {
  agent: AgentCliUpdateAgent
  installedVersion: string
  channelLatestVersion: string
  /** Newest first. */
  models: AgentCliModelRequirement[]
  /** Command to switch to a faster channel that satisfies these models, when one exists. */
  switchCommand?: string
}

/** `agentCliUpdate.check`'s answer; `current` and `channelLags` are absent from older hosts (or omitted when empty). */
export type AgentCliUpdateCheckResult = {
  updates: AgentCliUpdate[]
  current?: AgentCliUpdateAgent[]
  /** The versions of the `current` agents; absent from hosts that predate it. */
  installed?: Partial<Record<AgentCliUpdateAgent, string>>
  channelLags?: AgentCliChannelLag[]
}

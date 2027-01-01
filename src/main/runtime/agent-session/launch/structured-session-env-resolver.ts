import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

/** What of a composed launch its session env may depend on. */
export type SessionEnvLaunch = {
  cwd: string
  /** The agent's own config folder for this launch, where its part names one. */
  configDir?: string
}

export type SessionEnvResolver = (
  record: AgentSessionRecord,
  launch?: SessionEnvLaunch
) => Promise<Record<string, string>>

export type GitHubEnvResolver = (
  record: AgentSessionRecord,
  env: Readonly<Record<string, string>>
) => Promise<Record<string, string>>

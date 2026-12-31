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
) => Promise<Record<string, string> | SessionEnvironment>

type SessionEnvironment = { env: Record<string, string>; envToDelete: readonly string[] }

function isSessionEnvironment(
  value: Record<string, string> | SessionEnvironment
): value is SessionEnvironment {
  return Array.isArray(value.envToDelete)
}

export function unpackSessionEnvironment(
  value: Record<string, string> | SessionEnvironment | undefined
): { env: Record<string, string> | null; envToDelete: readonly string[] } {
  return value && isSessionEnvironment(value) ? value : { env: value ?? null, envToDelete: [] }
}

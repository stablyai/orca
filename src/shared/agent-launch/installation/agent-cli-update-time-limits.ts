import type { AgentCliUpdateAgent } from './agent-cli-update'

export const AGENT_CLI_UPDATER_MAX_MS = 10 * 60_000

/** These native installers download large binaries without reporting progress. */
export function agentCliUpdaterTimeLimits(
  agent?: AgentCliUpdateAgent,
  npmInstall = false
): {
  idleStop: boolean
  timeoutMs: number
} {
  const silentDownload = agent === 'codex' || agent === 'antigravity'
  return {
    idleStop: !silentDownload && !npmInstall,
    timeoutMs: silentDownload ? 30 * 60_000 : AGENT_CLI_UPDATER_MAX_MS
  }
}

/** Leave time for version reads and output cleanup after the host's bounded update. */
export function agentCliUpdateRunTimeoutMs(agent?: AgentCliUpdateAgent): number {
  return agentCliUpdaterTimeLimits(agent).timeoutMs + 2 * 60_000
}

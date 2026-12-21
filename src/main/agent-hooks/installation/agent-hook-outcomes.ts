import { isAgentHookInstallFailure } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  type AgentStatusHooksSettings,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'

export type AgentHookFailure = { status: AgentHookInstallStatus; removing: boolean }

// Latest failed hook write per agent this session; that agent's next real outcome replaces it.
const failures = new Map<string, AgentHookFailure>()
const listeners = new Set<(agents: string[]) => void>()

/** Every attempted hook write lands here: Settings, runtime and CLI edits, and startup installs. */
export function recordAgentHookOutcomes(
  statuses: readonly AgentHookInstallStatus[],
  removing: boolean
): void {
  for (const status of statuses) {
    // Removal that finds nothing succeeded; an enable that leaves nothing installed did not.
    if (isAgentHookInstallFailure(status) || (!removing && status.state === 'not_installed')) {
      failures.set(status.agent, { status, removing })
    } else if (status.state !== 'skipped') {
      // A skip changed nothing on disk, so an earlier failure still stands.
      failures.delete(status.agent)
    }
  }
  if (statuses.length) {
    const agents = statuses.map((status) => status.agent)
    for (const listener of listeners) {
      listener(agents)
    }
  }
}

/** Failures that still describe disk: a failed install while the agent stays on and its hooks stay absent, a failed removal while it stays off. */
export function readAgentHookFailures(
  settings: AgentStatusHooksSettings,
  present: readonly string[] = []
): AgentHookFailure[] {
  for (const { status, removing } of failures.values()) {
    if (
      removing === isAgentStatusHooksEnabledForAgent(settings, status.agent) ||
      (!removing && present.includes(status.agent))
    ) {
      failures.delete(status.agent)
    }
  }
  return [...failures.values()]
}

export function onAgentHookOutcomes(listener: (agents: string[]) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

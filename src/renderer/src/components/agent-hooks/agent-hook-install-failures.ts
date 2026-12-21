import { useSyncExternalStore } from 'react'
import type { AgentHookEnableResult } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'

// This window's latest failed Settings install per agent; a later result for the agent replaces it.
let failures = new Map<string, AgentHookInstallStatus>()
const listeners = new Set<() => void>()

function publish(next: Map<string, AgentHookInstallStatus>): void {
  failures = next
  for (const listener of listeners) {
    listener()
  }
}

export function recordAgentHookEnableResult(result: AgentHookEnableResult): void {
  const next = new Map(failures)
  for (const agent of result.agents) {
    next.delete(agent)
  }
  for (const failure of result.failures) {
    next.set(failure.agent, failure)
  }
  publish(next)
}

export function clearAgentHookInstallFailures(): void {
  if (failures.size > 0) {
    publish(new Map())
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useAgentHookInstallFailures(): ReadonlyMap<string, AgentHookInstallStatus> {
  return useSyncExternalStore(subscribe, () => failures)
}

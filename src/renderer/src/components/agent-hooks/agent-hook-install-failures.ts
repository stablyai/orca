import { useEffect, useSyncExternalStore } from 'react'
import type { AgentHookEnableResult } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'

// This window's latest failed Settings install per agent; a later result for the agent replaces it.
let failures = new Map<string, AgentHookInstallStatus>()
const listeners = new Set<() => void>()

function recordAgentHookEnableResult(result: AgentHookEnableResult): void {
  const next = new Map(failures)
  for (const agent of result.agents) {
    next.delete(agent)
  }
  for (const failure of result.failures) {
    next.set(failure.agent, failure)
  }
  failures = next
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useAgentHookInstallFailures(): ReadonlyMap<string, AgentHookInstallStatus> {
  return useSyncExternalStore(subscribe, () => failures)
}

/** Root-mounted so a failure saved while Settings is closed still shows on its row later. */
export function AgentHookInstallFailureRecorder(): null {
  useEffect(() => window.api.settings.onAgentHookEnableResult?.(recordAgentHookEnableResult), [])
  return null
}

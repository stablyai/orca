import { useMemo, useSyncExternalStore } from 'react'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { recomputeOn } from '../hooks/recompute-on'
import { mobileAgentHostKey, useMobileAgentHostScope } from './mobile-agent-host-context'
import { formatMobileAgentTypeLabel, mobileTuiAgentLabel } from './mobile-tui-agents'
import {
  registeredAgentMarksVersion,
  subscribeRegisteredAgentMarks
} from './registered-agent-marks'

/** The agent's name on screen; a custom agent's appears once its computer has told it. */
export function useMobileTuiAgentLabel(agent: string, hostId?: string | null): string
export function useMobileTuiAgentLabel(
  agent: string | null | undefined,
  hostId?: string | null
): string | undefined
export function useMobileTuiAgentLabel(
  agent: string | null | undefined,
  hostId?: string | null
): string | undefined {
  const contextHost = useMobileAgentHostScope()
  const scope = mobileAgentHostKey(hostId ?? contextHost)
  return useSyncExternalStore(subscribeRegisteredAgentMarks, () =>
    agent ? mobileTuiAgentLabel(agent, scope) : undefined
  )
}

/** Formats an agent type reactively for the given or ambient computer scope. */
export function useMobileAgentTypeLabel(
  agentType: AgentType | null | undefined,
  hostId?: string | null,
  fallbackLabel = 'Agent'
): string {
  const contextHost = useMobileAgentHostScope()
  const scope = mobileAgentHostKey(hostId ?? contextHost)
  return useSyncExternalStore(subscribeRegisteredAgentMarks, () =>
    formatMobileAgentTypeLabel(agentType, scope, fallbackLabel)
  )
}

/** Version token that bumps when registered custom agent names change for `hostId` (or any host if omitted). */
export function useMobileRegisteredAgentLabelsVersion(hostId?: string | null): number {
  const scope = mobileAgentHostKey(hostId)
  return useSyncExternalStore(subscribeRegisteredAgentMarks, () =>
    registeredAgentMarksVersion(scope)
  )
}

/** Words any agent; renders again when a custom agent's name arrives or changes. */
export function useMobileTuiAgentLabels(hostId?: string | null): (agent: string) => string {
  const contextHost = useMobileAgentHostScope()
  const scope = mobileAgentHostKey(hostId ?? contextHost)
  const version = useSyncExternalStore(subscribeRegisteredAgentMarks, () =>
    registeredAgentMarksVersion(scope)
  )
  return useMemo(
    () => recomputeOn([version], () => (agent: string) => mobileTuiAgentLabel(agent, scope)),
    [scope, version]
  )
}

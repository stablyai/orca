import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { useAppStateView, useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { readRuntimeStatusesForView } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useCallback } from 'react'
import type { AgentSessionRegisteredAgent } from '#shared/agent-session/agent-discovery/agent-session-registered-agents'
import type { AgentSessionCapabilities } from '#shared/agent-session/capabilities/agent-session-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  readHostStructuredAgentsForRuntime,
  subscribeHostStructuredAgents,
  type HostStructuredAgentsStatuses
} from './host-structured-agents'
import { useHostStructuredAgentsVersion } from './chat-provider-agents'
export { useHostStructuredAgentsVersion } from './chat-provider-agents'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

/** Catalog revision and view-scoped runtime statuses for host-scoped agent labels/icons; wakes on catalog updates and paired runtime restarts. */
export function useHostAgentCatalogRevision(executionHostId?: string): {
  revision: string
  statuses: HostStructuredAgentsStatuses
} {
  const agentsVersion = useHostStructuredAgentsVersion()
  const view = useAppStateView()
  const parsed = executionHostId ? parseExecutionHostId(executionHostId) : null
  const environmentId = parsed?.kind === 'runtime' ? parsed.environmentId : null
  const runtimeId = useRuntimeHostStatusViewSelector(environmentId, (entry) =>
    environmentId === null ? null : (lastVerifiedRuntimeStatus(entry)?.runtimeId ?? null)
  )
  return {
    revision: `${agentsVersion}:${runtimeId ?? ''}`,
    statuses: executionHostId !== undefined ? readRuntimeStatusesForView(view) : undefined
  }
}

/** Whether a mid-turn send cancels the running turn: live session report first, else host's registered capability. */
export function structuredAgentSteerInterrupts(
  record: AgentSessionRegisteredAgent | undefined,
  reported?: AgentSessionCapabilities['steering']
): boolean {
  return (reported ?? record?.capabilities.steering) === 'queue'
}

/** The agent's record as the chat's host listed it; undefined until (or unless) it has. */
export function useHostStructuredAgent(
  target: RuntimeClientTarget,
  agent: string
): AgentSessionRegisteredAgent | undefined {
  const environmentId = agent && target.kind === 'environment' ? target.environmentId : null
  const runtimeId = useRuntimeHostStatusViewSelector(environmentId, (entry) =>
    environmentId === null ? null : lastVerifiedRuntimeStatus(entry)?.runtimeId
  )
  const executionHostId =
    environmentId === null ? LOCAL_EXECUTION_HOST_ID : toRuntimeExecutionHostId(environmentId)
  const read = useCallback(
    () =>
      !agent
        ? undefined
        : readHostStructuredAgentsForRuntime(executionHostId, runtimeId)?.find(
            (row) => row.agent === agent
          ),
    [agent, executionHostId, runtimeId]
  )
  return useAppViewExternalStore(
    agent ? subscribeHostStructuredAgents : subscribeToNothing,
    read,
    read
  )
}

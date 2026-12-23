import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useCallback } from 'react'
import type { AgentSessionRegisteredAgent } from '../../../../../shared/agent-session/agent-discovery/agent-session-registered-agents'
import type { AgentSessionCapabilities } from '../../../../../shared/agent-session/capabilities/agent-session-capabilities'
import { isAgentSessionHandleProvider } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  readHostStructuredAgentsForRuntime,
  subscribeHostStructuredAgents
} from './host-structured-agents'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Whether a chat may carry images: what its session's options report said, else what its host
 *  registered for the agent, else what every build has always sent the agents it ships. An unlisted
 *  agent claims nothing. */
export function structuredAgentAcceptsImages(
  record: AgentSessionRegisteredAgent | undefined,
  agent: string,
  reported?: boolean
): boolean {
  return (
    reported ?? (record ? record.capabilities.imagePrompts : isAgentSessionHandleProvider(agent))
  )
}

/** Whether a mid-turn send cancels the running turn: live session report first, else host's registered capability. */
export function structuredAgentSteerInterrupts(
  record: AgentSessionRegisteredAgent | undefined,
  reported?: AgentSessionCapabilities['steering']
): boolean {
  return (reported ?? record?.capabilities.steering) === 'queue'
}

/** Whether the agent supports explicit interrupt-priority steers (`priority: 'now'`). */
export function structuredAgentInterruptSteers(
  record: AgentSessionRegisteredAgent | undefined
): boolean {
  return record?.capabilities.interruptSteers === true
}

/** The agent's record as the chat's host listed it; undefined until (or unless) it has. */
export function useHostStructuredAgent(
  target: RuntimeClientTarget,
  agent: string
): AgentSessionRegisteredAgent | undefined {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const runtimeId = useRuntimeHostStatusViewSelector(environmentId, (entry) =>
    environmentId === null ? null : lastVerifiedRuntimeStatus(entry)?.runtimeId
  )
  const executionHostId =
    environmentId === null ? LOCAL_EXECUTION_HOST_ID : toRuntimeExecutionHostId(environmentId)
  const read = useCallback(
    () =>
      readHostStructuredAgentsForRuntime(executionHostId, runtimeId)?.find(
        (row) => row.agent === agent
      ),
    [agent, executionHostId, runtimeId]
  )
  return useAppViewExternalStore(subscribeHostStructuredAgents, read, read)
}

import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { agentTypeToIconAgent } from '#shared/agent-status/presentation/agent-type-icon-agent'
import {
  customAgentLabelsVersion,
  subscribeCustomAgentLabels
} from '#shared/agent-status/presentation/custom-agent-label-registry'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useCallback, useEffect, useMemo } from 'react'
import type { AgentSessionRegisteredAgent } from '#shared/agent-session/agent-discovery/agent-session-registered-agents'
import type { AgentSessionCapabilities } from '#shared/agent-session/capabilities/agent-session-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  hostCustomCliCatalogVersion,
  readHostCustomCliAgents,
  subscribeHostCustomCliCatalog,
  warmHostAgentLaunchPreferences
} from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import {
  readHostStructuredAgents,
  readHostStructuredAgentsForRuntime,
  subscribeHostStructuredAgents,
  type HostStructuredAgentsStatuses
} from './host-structured-agents'
import { useHostStructuredAgentsVersion } from './chat-provider-agents'
export { useHostStructuredAgentsVersion } from './chat-provider-agents'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

const EMPTY_RUNTIME_STATUSES: ReadonlyMap<string, RuntimeEnvironmentStatus> = new Map()
const ZERO_VERSION = (): number => 0

export function isCustomCliAgentCandidate(agentType: string | null | undefined): boolean {
  return (
    Boolean(agentType) &&
    agentType !== 'unknown' &&
    agentType !== 'qodercli' &&
    agentType !== 'qoderclicn' &&
    agentTypeToIconAgent(agentType) === null
  )
}

/** Catalog revision and stable single-host statuses map for host-scoped agent labels/icons; wakes only on catalog updates or this host's paired runtimeId changes. */
export function useHostAgentCatalogRevision(
  executionHostId?: string,
  agentType?: string | readonly (string | null | undefined)[] | null
): {
  revision: string
  statuses: HostStructuredAgentsStatuses
} {
  const agentsVersion = useHostStructuredAgentsVersion()
  const parsed =
    executionHostId === undefined ? null : parseRoutableExecutionHostId(executionHostId)
  const environmentId = parsed?.kind === 'runtime' ? parsed.environmentId : null
  const tracksLocalLabels =
    executionHostId === undefined || parsed?.kind === 'local' || parsed?.kind === 'ssh'
  const subscribeCustomCli =
    environmentId !== null
      ? subscribeHostCustomCliCatalog
      : tracksLocalLabels
        ? subscribeCustomAgentLabels
        : subscribeToNothing
  const readCustomCliVersion =
    environmentId !== null
      ? hostCustomCliCatalogVersion
      : tracksLocalLabels
        ? customAgentLabelsVersion
        : ZERO_VERSION
  const customCliVersion = useAppViewExternalStore(
    subscribeCustomCli,
    readCustomCliVersion,
    readCustomCliVersion
  )
  const runtimeId = useRuntimeHostStatusViewSelector(environmentId, (entry) =>
    environmentId === null || isRuntimeHostContactRevoked(entry)
      ? null
      : (lastVerifiedRuntimeStatus(entry)?.runtimeId ?? null)
  )
  const statuses = useMemo<HostStructuredAgentsStatuses>(() => {
    if (environmentId === null) {
      return undefined
    }
    if (runtimeId === null) {
      return EMPTY_RUNTIME_STATUSES
    }
    return new Map<string, RuntimeEnvironmentStatus>([
      [
        environmentId,
        {
          status: {
            runtimeId,
            rendererGraphEpoch: 0,
            graphStatus: 'ready',
            authoritativeWindowId: null,
            liveTabCount: 0,
            liveLeafCount: 0
          },
          checkedAt: 0
        }
      ]
    ])
  }, [environmentId, runtimeId])
  const structuredAgents =
    environmentId !== null && runtimeId !== null
      ? readHostStructuredAgents(executionHostId!, statuses)
      : undefined
  const isUnresolvedCustomCliCandidate = (candidate: string | null | undefined): boolean =>
    isCustomCliAgentCandidate(candidate) &&
    structuredAgents?.some((row) => row.agent === candidate) !== true
  const needsPairedCustomCliWarm =
    environmentId !== null &&
    runtimeId !== null &&
    readHostCustomCliAgents(executionHostId!, statuses) === undefined &&
    (typeof agentType === 'string'
      ? isUnresolvedCustomCliCandidate(agentType)
      : Array.isArray(agentType)
        ? agentType.some(isUnresolvedCustomCliCandidate)
        : false)
  useEffect(() => {
    if (needsPairedCustomCliWarm && environmentId !== null && runtimeId !== null) {
      warmHostAgentLaunchPreferences(environmentId, runtimeId)
    }
  }, [environmentId, needsPairedCustomCliWarm, runtimeId])
  return {
    revision: `${agentsVersion}:${customCliVersion}:${runtimeId ?? ''}`,
    statuses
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

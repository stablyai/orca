import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionTargetSelection } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getStructuredAgentSessionStatusFeed,
  type StructuredAgentSessionStatusFeedOwner
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { structuredAgentSessionOptionStamp } from '#shared/agent-session/options/reconciliation/structured-agent-session-option-state'
import { runtimePermissionReport } from '#shared/agent-session/options/permissions/structured-agent-session-permission-option'
import type { StructuredAgentSessionViewArgs } from '../structured/structured-agent-session-view-contract'

/** The host feed plus a subscription that wakes only for this chat's updates. */
export function useSessionFeed(
  sessionId: string,
  target: RuntimeClientTarget
): {
  feed: StructuredAgentSessionStatusFeedOwner
  subscribe: (listener: () => void) => () => void
} {
  const feed = useMemo(() => getStructuredAgentSessionStatusFeed(target), [target])
  useEffect(() => feed.activate(), [feed])
  const subscribe = useCallback(
    (listener: () => void) => feed.subscribeSession(sessionId, listener),
    [feed, sessionId]
  )
  return { feed, subscribe }
}

/** Return the status summary only when it matches the active provider and winning switch fence. */
export function structuredAgentSessionStatusForProvider(
  summary: AgentSessionStatusSummary | undefined,
  agent: AgentType,
  providerSwitchFence?: number | null
): AgentSessionStatusSummary | undefined {
  if (!summary || summary.agent !== agent) {
    return undefined
  }
  if (
    providerSwitchFence !== null &&
    providerSwitchFence !== undefined &&
    summary.providerSwitchedAtFence !== providerSwitchFence
  ) {
    return undefined
  }
  return summary
}

/** Option state reads only the permission answer and observation, so other summary fields never re-render the chat. */
export function useStructuredAgentSessionPermissionStatus(
  sessionId: string,
  target: RuntimeClientTarget,
  fence: number | null,
  agent: AgentType,
  providerSwitchFence?: number | null
): {
  permissionReport: ReturnType<typeof runtimePermissionReport>
  launchPermissionMode: string | undefined
  runningPermissionMode: string | undefined
  observation: 'live' | 'unverifiable'
} {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  const matchedSummary = () =>
    structuredAgentSessionStatusForProvider(
      feed.getSnapshot().get(sessionId),
      agent,
      providerSwitchFence
    )
  const permissionReport = useSyncExternalStore(
    subscribe,
    () => runtimePermissionReport(matchedSummary(), fence),
    () => runtimePermissionReport(undefined, fence)
  )
  const observation = useSyncExternalStore(
    subscribe,
    () => feed.getSessionObservation(sessionId),
    () => 'unverifiable' as const
  )
  const launchPermissionMode = useSyncExternalStore(
    subscribe,
    () => matchedSummary()?.launchPermissionMode,
    () => undefined
  )
  const runningPermissionMode = useSyncExternalStore(
    subscribe,
    () => matchedSummary()?.runningPermissionMode,
    () => undefined
  )
  return { permissionReport, launchPermissionMode, runningPermissionMode, observation }
}

/** Subscribe only to startup phase changes, avoiding unrelated status renders. */
export function useStructuredAgentSessionHostExecutionPhase(
  sessionId: string,
  target: RuntimeClientTarget
): NonNullable<AgentSessionStatusSummary['hostExecutionPhase']> | null {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  return useSyncExternalStore(
    subscribe,
    () => feed.getSnapshot().get(sessionId)?.hostExecutionPhase ?? null,
    () => null
  )
}

/** Which of these chats the host says are starting their agent; wakes only for their updates. */
export function useStructuredAgentSessionsStarting(
  sessionIds: readonly string[],
  target: RuntimeClientTarget
): ReadonlySet<string> {
  const feed = useMemo(() => getStructuredAgentSessionStatusFeed(target), [target])
  useEffect(() => feed.activate(), [feed])
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubscribes = sessionIds.map((id) => feed.subscribeSession(id, listener))
      return () => unsubscribes.forEach((unsubscribe) => unsubscribe())
    },
    [feed, sessionIds]
  )
  // A joined key keeps the snapshot stable between unrelated updates.
  const key = useSyncExternalStore(
    subscribe,
    () =>
      sessionIds
        .filter((id) => feed.getSnapshot().get(id)?.hostExecutionPhase === 'starting')
        .join('\n'),
    () => ''
  )
  return useMemo(() => new Set(key ? key.split('\n') : []), [key])
}

/** The agent copy this chat runs as, from its host; null for the agent itself or an older host. */
export function useStructuredAgentSessionAgentCopy(
  sessionId: string,
  target: RuntimeClientTarget
): string | null {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  return useSyncExternalStore(
    subscribe,
    () => feed.getSnapshot().get(sessionId)?.agentCopy ?? null,
    () => null
  )
}

/** Whether the host says this chat runs on its program's own login; an older host never does. */
export function useStructuredAgentSessionOwnLogin(
  sessionId: string,
  target: RuntimeClientTarget
): boolean {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  return useSyncExternalStore(
    subscribe,
    () => feed.getSnapshot().get(sessionId)?.ownLogin === true,
    () => false
  )
}

/** The agent's own id for the conversation this chat now continues; null while it has none. */
export function useStructuredAgentSessionProviderSessionId(
  sessionId: string,
  target: RuntimeClientTarget
): string | null {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  return useSyncExternalStore(
    subscribe,
    () => feed.getSnapshot().get(sessionId)?.providerSession?.id ?? null,
    () => null
  )
}

function hostExecutionKey(summary: AgentSessionStatusSummary | undefined): string {
  if (!summary) {
    return ''
  }
  return JSON.stringify([
    summary.hostExecutionPhase ?? null,
    summary.stopping ? 1 : 0,
    structuredAgentSessionOptionStamp(summary),
    summary.agent ?? null,
    summary.providerSwitchedAtFence ?? null,
    summary.stagedTargetSelection ?? null,
    summary.startingMcpServers ?? null
  ])
}

export type StructuredAgentSessionHostExecution = {
  phase: ReturnType<typeof useStructuredAgentSessionHostExecutionPhase>
  stopping: boolean
  optionStamp: string
  agent: string | null
  providerSwitchedAtFence: number | null
  stagedTargetSelection: StructuredAgentSessionTargetSelection | null | undefined
  /** The servers an agent that is still starting was handed; null once it answered, or on an older host. */
  startingMcpServers: readonly string[] | null
}

export const EMPTY_STRUCTURED_AGENT_SESSION_HOST_EXECUTION: StructuredAgentSessionHostExecution = {
  phase: null,
  stopping: false,
  optionStamp: '',
  agent: null,
  providerSwitchedAtFence: null,
  stagedTargetSelection: undefined,
  startingMcpServers: null
}

/** One feed subscription per chat covering startup phase, stopping, options, active agent and staged target. */
export function useStructuredAgentSessionHostExecution(
  sessionId: string,
  target: RuntimeClientTarget
): StructuredAgentSessionHostExecution {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  const key = useSyncExternalStore(
    subscribe,
    () => hostExecutionKey(feed.getSnapshot().get(sessionId)),
    () => ''
  )
  return useMemo(() => {
    if (!key) {
      return EMPTY_STRUCTURED_AGENT_SESSION_HOST_EXECUTION
    }
    const [
      phaseRaw,
      stoppingRaw,
      optionStamp,
      agentRaw,
      switchFenceRaw,
      stagedTargetSelection,
      startingMcpServers
    ]: [
      string | null,
      number,
      string,
      string | null,
      number | null,
      StructuredAgentSessionTargetSelection | null,
      string[] | null
    ] = JSON.parse(key)
    return {
      phase: phaseRaw === 'starting' || phaseRaw === 'ready' ? phaseRaw : null,
      stopping: stoppingRaw === 1,
      optionStamp: optionStamp ?? '',
      agent: agentRaw || null,
      providerSwitchedAtFence: typeof switchFenceRaw === 'number' ? switchFenceRaw : null,
      stagedTargetSelection: stagedTargetSelection ?? null,
      startingMcpServers
    }
  }, [key])
}

/** Every structured session reader passes the host's execution state, so options and catalog track the host's start. */
export function structuredAgentSessionHostExecutionArgs(
  hostExecution: ReturnType<typeof useStructuredAgentSessionHostExecution>
): Pick<
  StructuredAgentSessionViewArgs,
  'hostStopping' | 'hostOptionStamp' | 'providerStarting' | 'providerRunning'
> {
  return {
    hostStopping: hostExecution.stopping,
    hostOptionStamp: hostExecution.optionStamp,
    providerStarting: hostExecution.phase === 'starting',
    // A start's own verdict (a signed-out agent) exists only once that start is proven.
    providerRunning: hostExecution.phase === 'ready'
  }
}

/** Subscribe only to rewind recovery changes, avoiding unrelated status renders. */
export function useStructuredAgentSessionRewindBlockedReason(
  sessionId: string,
  target: RuntimeClientTarget
): NonNullable<AgentSessionStatusSummary['rewindBlockedReason']> | null {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  return useSyncExternalStore(
    subscribe,
    () => feed.getSnapshot().get(sessionId)?.rewindBlockedReason ?? null,
    () => null
  )
}

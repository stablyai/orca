import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import type {
  AgentSessionPendingProviderSwitchSummary,
  AgentSessionStatusSummary
} from '../../../../../../shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getStructuredAgentSessionStatusFeed,
  type StructuredAgentSessionStatusFeedOwner
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { structuredAgentSessionOptionStamp } from '../../../../../../shared/agent-session/options/reconciliation/structured-agent-session-option-state'
import { runtimePermissionReport } from '../../../../../../shared/agent-session/options/permissions/structured-agent-session-permission-option'

/** The host feed plus a subscription that wakes only for this chat's updates. */
function useSessionFeed(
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

/** Option state reads only the permission answer and observation, so other summary fields never re-render the chat. */
export function useStructuredAgentSessionPermissionStatus(
  sessionId: string,
  target: RuntimeClientTarget,
  fence: number | null
): {
  permissionReport: ReturnType<typeof runtimePermissionReport>
  launchPermissionMode: string | undefined
  runningPermissionMode: string | undefined
  observation: 'live' | 'unverifiable'
} {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  const permissionReport = useSyncExternalStore(
    subscribe,
    () => runtimePermissionReport(feed.getSnapshot().get(sessionId), fence),
    () => runtimePermissionReport(undefined, fence)
  )
  const observation = useSyncExternalStore(
    subscribe,
    () => feed.getSessionObservation(sessionId),
    () => 'unverifiable' as const
  )
  const launchPermissionMode = useSyncExternalStore(
    subscribe,
    () => feed.getSnapshot().get(sessionId)?.launchPermissionMode,
    () => undefined
  )
  const runningPermissionMode = useSyncExternalStore(
    subscribe,
    () => feed.getSnapshot().get(sessionId)?.runningPermissionMode,
    () => undefined
  )
  return { permissionReport, launchPermissionMode, runningPermissionMode, observation }
}

export function useStructuredAgentSessionOptionStamp(
  sessionId: string,
  target: RuntimeClientTarget
): string {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  return useSyncExternalStore(
    subscribe,
    () => structuredAgentSessionOptionStamp(feed.getSnapshot().get(sessionId)),
    () => ''
  )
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

/** Whether the host says a person's Stop is still ending the work; an older host never does. */
export function useStructuredAgentSessionHostStopping(
  sessionId: string,
  target: RuntimeClientTarget
): boolean {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  return useSyncExternalStore(
    subscribe,
    () => feed.getSnapshot().get(sessionId)?.stopping === true,
    () => false
  )
}

export function useStructuredAgentSessionActiveAgent(
  sessionId: string,
  target: RuntimeClientTarget
): string | null {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  return useSyncExternalStore(
    subscribe,
    () => feed.getSnapshot().get(sessionId)?.agent ?? null,
    () => null
  )
}

function pendingSwitchKey(pending: AgentSessionPendingProviderSwitchSummary | undefined): string {
  if (!pending) {
    return ''
  }
  return [
    pending.agent,
    pending.model ?? '',
    pending.effort ?? '',
    pending.fastMode ?? '',
    pending.serviceTier ?? ''
  ].join('\u0000')
}

export function useStructuredAgentSessionPendingSwitch(
  sessionId: string,
  target: RuntimeClientTarget
): AgentSessionPendingProviderSwitchSummary | null {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  const key = useSyncExternalStore(
    subscribe,
    () => pendingSwitchKey(feed.getSnapshot().get(sessionId)?.pendingProviderSwitch),
    () => ''
  )
  return useMemo(() => {
    if (!key) {
      return null
    }
    const [agent, model, effort, fastMode, serviceTier] = key.split('\u0000')
    return {
      agent,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(fastMode ? { fastMode } : {}),
      ...(serviceTier ? { serviceTier } : {})
    }
  }, [key])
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
    summary.pendingProviderSwitch ?? null
  ])
}

/** One feed subscription per chat covering startup phase, stopping, options, active agent and pending switch. */
export function useStructuredAgentSessionHostExecution(
  sessionId: string,
  target: RuntimeClientTarget
): {
  phase: ReturnType<typeof useStructuredAgentSessionHostExecutionPhase>
  stopping: boolean
  optionStamp: string
  agent: string | null
  pendingSwitch: AgentSessionPendingProviderSwitchSummary | null
} {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  const key = useSyncExternalStore(
    subscribe,
    () => hostExecutionKey(feed.getSnapshot().get(sessionId)),
    () => ''
  )
  return useMemo(() => {
    if (!key) {
      return { phase: null, stopping: false, optionStamp: '', agent: null, pendingSwitch: null }
    }
    const [phaseRaw, stoppingRaw, optionStamp, agentRaw, pendingSwitch]: [
      string | null,
      number,
      string,
      string | null,
      AgentSessionPendingProviderSwitchSummary | null
    ] = JSON.parse(key)
    return {
      phase: phaseRaw === 'starting' || phaseRaw === 'ready' ? phaseRaw : null,
      stopping: stoppingRaw === 1,
      optionStamp: optionStamp ?? '',
      agent: agentRaw || null,
      pendingSwitch: pendingSwitch ?? null
    }
  }, [key])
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

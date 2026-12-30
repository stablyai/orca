import {
  AGENT_SESSION_AVAILABILITY_METHOD,
  agentSessionAvailabilityVersionsPending,
  decodeAgentSessionAvailabilityFrame,
  type AgentSessionAgentAvailability
} from '../../../../../shared/agent-session/agent-discovery/agent-session-agent-availability'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { subscribeRuntimeRpc } from '../../rpc/subscriptions/runtime-rpc-subscribe'
import { createListenerSet } from '../../../../../shared/collections/listener-set'
import {
  readHostStructuredAgentsForRuntime,
  refreshHostStructuredAgents
} from './host-structured-agents'

/** One agent-health projection per host/runtime/pairing serves all workspace menus. Restart/re-pair needs a new answer; reconnect/lost readers retain received snapshots. Initial failure has no roster and differs from a received empty frame. */
export type HostStructuredAgentAvailability =
  | { state: 'pending' | 'unavailable' }
  | { state: 'received'; byAgent: ReadonlyMap<string, AgentSessionAgentAvailability> }

export type HostStructuredAgentAvailabilityOwner = {
  target: RuntimeClientTarget
  executionHostId: string
  /** Null for the local runtime. */
  runtimeId: string | null
  pairingRevision: number | undefined
}

type Resource = {
  executionHostId: string
  runtimeId: string | null
  holders: number
  /** Latest display snapshot (may be provisional while version checks are still pending). */
  model: HostStructuredAgentAvailability
  /** Latest settled snapshot for launch acquisition; never holds provisional data. */
  settledModel: HostStructuredAgentAvailability
  first?: Promise<void>
  /** Set while a stream is open; a lost one reopens on the next acquire, keeping the model. */
  close: (() => void) | null
}

const NOT_READY: HostStructuredAgentAvailability = { state: 'pending' }
const resources = new Map<string, Resource>()
const listeners = createListenerSet()

function availabilityKey(
  executionHostId: string,
  runtimeId: string | null,
  pairingRevision: number | undefined
) {
  return [executionHostId, runtimeId ?? '', pairingRevision ?? ''].join('\u0000')
}

function open(key: string, resource: Resource, target: RuntimeClientTarget): void {
  let barrier: PromiseWithResolvers<void> | null = Promise.withResolvers<void>()
  resource.first = barrier.promise
  let unsubscribe: (() => void) | null = null
  const resolveBarrier = (): void => {
    const pending = barrier
    barrier = null
    pending?.resolve()
  }
  const close = (): void => {
    resource.close = null
    resolveBarrier()
    unsubscribe?.()
  }
  let settledOnce = false
  // Only this open's stream, while its entry is current, may publish or be lost.
  const live = (): boolean => resources.get(key) === resource && resource.close === close
  // Why settled only: one pass sends many pending frames, and every refresh is a forced request.
  const refreshChangedCatalog = (
    byAgent: ReadonlyMap<string, AgentSessionAgentAvailability>
  ): void => {
    const isUpdate = settledOnce
    settledOnce = true
    const cached = readHostStructuredAgentsForRuntime(resource.executionHostId, resource.runtimeId)
    if (
      cached &&
      (isUpdate || cached.length !== byAgent.size || cached.some((row) => !byAgent.has(row.agent)))
    ) {
      void refreshHostStructuredAgents(
        resource.executionHostId,
        [STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY],
        resource.runtimeId
      )
    }
  }
  const settle = (
    byAgent: ReadonlyMap<string, AgentSessionAgentAvailability>,
    versionsPending: boolean
  ): void => {
    resource.model = { state: 'received', byAgent }
    // An early snapshot shows the installed agents, but callers waiting for the version-checked
    // answer keep waiting for the settled one. A subsequent pending recheck renews the barrier.
    if (versionsPending) {
      if (!barrier) {
        barrier = Promise.withResolvers<void>()
        resource.first = barrier.promise
      }
    } else {
      resource.settledModel = { state: 'received', byAgent }
      resolveBarrier()
      refreshChangedCatalog(byAgent)
    }
    listeners.notify()
  }
  const lose = (): void => {
    if (live()) {
      let changed = false
      if (resource.settledModel.state === 'pending') {
        resource.settledModel = { state: 'unavailable' }
        changed = true
      }
      if (resource.model.state === 'pending') {
        resource.model = { state: 'unavailable' }
        changed = true
      }
      close()
      if (changed) {
        listeners.notify()
      }
    }
  }
  resource.close = close
  void subscribeRuntimeRpc(
    target,
    AGENT_SESSION_AVAILABILITY_METHOD,
    {},
    {
      onEvent: (frame) => {
        const byAgent = live() ? decodeAgentSessionAvailabilityFrame(frame) : null
        if (byAgent) {
          settle(byAgent, agentSessionAvailabilityVersionsPending(frame))
        }
      },
      onError: lose,
      onClose: lose
    }
  ).then((handle) => {
    if (live()) {
      unsubscribe = handle.unsubscribe
    } else {
      handle.unsubscribe()
    }
  }, lose)
}

/** Holds the host's availability stream; the last holder's release closes it and keeps the
 *  snapshot. Call only for a host advertising the availability capability. */
export function acquireHostStructuredAgentAvailability(
  owner: HostStructuredAgentAvailabilityOwner
): () => void {
  const key = availabilityKey(owner.executionHostId, owner.runtimeId, owner.pairingRevision)
  let resource = resources.get(key)
  if (!resource) {
    // A retired runtime or an earlier pairing of this host is never read again.
    for (const [staleKey, stale] of resources) {
      if (stale.executionHostId === owner.executionHostId && stale.holders === 0) {
        resources.delete(staleKey)
      }
    }
    resource = {
      executionHostId: owner.executionHostId,
      runtimeId: owner.runtimeId,
      holders: 0,
      model: NOT_READY,
      settledModel: NOT_READY,
      close: null
    }
    resources.set(key, resource)
  }
  if (!resource.close) {
    open(key, resource, owner.target)
  }
  const held = resource
  held.holders += 1
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    held.holders -= 1
    // Same-commit reacquisition must retain the stream; defer last-holder close to a microtask.
    queueMicrotask(() => {
      if (held.holders === 0) {
        held.close?.()
      }
    })
  }
}

/** The host's last snapshot on this runtime and pairing; not ready before its first. */
export function readHostStructuredAgentAvailability(
  executionHostId: string,
  runtimeId: string | null | undefined,
  pairingRevision: number | undefined
): HostStructuredAgentAvailability {
  return runtimeId === undefined
    ? NOT_READY
    : (resources.get(availabilityKey(executionHostId, runtimeId, pairingRevision))?.model ??
        NOT_READY)
}

/** The host's last settled snapshot (never provisional) for launch acquisition. */
export function readSettledHostStructuredAgentAvailability(
  executionHostId: string,
  runtimeId: string | null | undefined,
  pairingRevision: number | undefined
): HostStructuredAgentAvailability {
  return runtimeId === undefined
    ? NOT_READY
    : (resources.get(availabilityKey(executionHostId, runtimeId, pairingRevision))?.settledModel ??
        NOT_READY)
}

export const subscribeHostStructuredAgentAvailability = listeners.subscribe

/** Settlement belongs to this open, even while an older snapshot is retained. */
export function firstHostStructuredAgentAvailability(
  owner: HostStructuredAgentAvailabilityOwner
): Promise<void> {
  return (
    resources.get(availabilityKey(owner.executionHostId, owner.runtimeId, owner.pairingRevision))
      ?.first ?? Promise.resolve()
  )
}

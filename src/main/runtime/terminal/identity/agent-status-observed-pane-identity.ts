import {
  resolveAgentStatusBinding,
  type AgentStatusRuntimeEnrichment,
  type ObservedAgentStatusPaneIdentity
} from '../../../agent-hooks/observations/agent-status-ipc-boundary'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/rows/status-row-types'
import type { AgentStatusClearIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { TerminalLaunchesPart } from '../launch/terminal-launches-part'
import {
  activeResumableConnectionId,
  canCoalesceStatus,
  isUnconditionalPaneClear,
  shiftOldestEvent,
  type PendingPaneBuffer,
  type PendingPaneEvent
} from './agent-status-startup-buffer'

type ObservedStatusRuntime = AgentStatusRuntimeEnrichment & {
  parts: { launches: Pick<TerminalLaunchesPart, 'clearSavedTerminalLaunchOnAgentHook'> }
}

type StartupStatusHookSource = {
  subscribeEnrichedStatus: (
    listener: (enriched: EnrichedAgentHookEventPayload) => void
  ) => () => void
  subscribePaneStatusClear: (listener: (clear: AgentStatusClearIpcPayload) => void) => () => void
  subscribeStatusDrop: (listener: (paneKey: string) => void) => () => void
}

/** Bounded like the hook server's own per-pane maps; eviction only degrades a row to `unobserved`. */
const MAX_OBSERVED_PANES = 1024
const MAX_PENDING_EVENTS_PER_PANE = 32

const UNOBSERVED: ObservedAgentStatusPaneIdentity = { kind: 'unobserved' }

/** Capture identity at observation: later fleet snapshots must not reattribute old rows to a new process/dispatch. */
export class AgentStatusObservedPaneIdentities {
  private readonly byPaneKey = new Map<string, ObservedAgentStatusPaneIdentity>()

  /** Unknown identity cannot invalidate the last observed identity. */
  record(paneKey: string, identity: ObservedAgentStatusPaneIdentity): void {
    if (identity.kind === 'unobserved') {
      return
    }
    this.byPaneKey.delete(paneKey)
    this.byPaneKey.set(paneKey, identity)
    while (this.byPaneKey.size > MAX_OBSERVED_PANES) {
      const oldest = this.byPaneKey.keys().next().value
      if (typeof oldest !== 'string') {
        break
      }
      this.byPaneKey.delete(oldest)
    }
  }

  read(paneKey: string): ObservedAgentStatusPaneIdentity {
    return this.byPaneKey.get(paneKey) ?? UNOBSERVED
  }
}

/** Buffers per-pane startup hook events in causal order until PTY recovery restores runtime identities. */
export class AgentStatusObservedPaneIdentityCapture {
  private readonly pendingByPane = new Map<string, PendingPaneBuffer>()
  private runtime: ObservedStatusRuntime | null = null

  constructor(private readonly identities: AgentStatusObservedPaneIdentities) {}

  subscribe(hookServer: StartupStatusHookSource): () => void {
    const unsubscribeEnriched = hookServer.subscribeEnrichedStatus((e) => this.observe(e))
    const unsubscribeClear = hookServer.subscribePaneStatusClear((clear) =>
      this.observeClear(clear)
    )
    const unsubscribeDrop = hookServer.subscribeStatusDrop((paneKey) => this.observeDrop(paneKey))
    return () => {
      unsubscribeEnriched()
      unsubscribeClear()
      unsubscribeDrop()
    }
  }

  private pushPaneEvent(paneKey: string, event: PendingPaneEvent): void {
    const buffer = this.pendingByPane.get(paneKey) ?? { events: [], evictedDurableEvents: [] }
    const last = buffer.events.at(-1)
    if (
      event.kind === 'forget' &&
      last?.kind === 'forget' &&
      isUnconditionalPaneClear(event.clear) &&
      isUnconditionalPaneClear(last.clear)
    ) {
      // Consecutive unconditional clears on the same pane are idempotent.
    } else if (
      event.kind === 'status' &&
      last?.kind === 'status' &&
      canCoalesceStatus(last.enriched, event.enriched)
    ) {
      buffer.events[buffer.events.length - 1] = event
    } else {
      if (buffer.events.length >= MAX_PENDING_EVENTS_PER_PANE) {
        shiftOldestEvent(buffer)
      }
      buffer.events.push(event)
    }
    this.pendingByPane.delete(paneKey)
    this.pendingByPane.set(paneKey, buffer)
    while (this.pendingByPane.size > MAX_OBSERVED_PANES) {
      const oldest = this.pendingByPane.keys().next().value
      if (typeof oldest !== 'string') {
        break
      }
      this.pendingByPane.delete(oldest)
    }
  }

  observe(enriched: EnrichedAgentHookEventPayload): void {
    if (this.runtime) {
      recordObservedAgentStatusPaneIdentity(this.identities, enriched, this.runtime)
      return
    }
    this.pushPaneEvent(enriched.paneKey, { kind: 'status', enriched })
  }

  observeClear(clear: AgentStatusClearIpcPayload): void {
    if (this.runtime) {
      return
    }
    if (!('paneKey' in clear)) {
      for (const [paneKey, buffer] of this.pendingByPane) {
        const activeConnectionId = activeResumableConnectionId(buffer)
        if (activeConnectionId !== undefined && activeConnectionId === clear.connectionId) {
          const last = buffer.events.at(-1)
          if (!(last?.kind === 'forget' && isUnconditionalPaneClear(last.clear))) {
            if (buffer.events.length >= MAX_PENDING_EVENTS_PER_PANE) {
              shiftOldestEvent(buffer)
            }
            buffer.events.push({ kind: 'forget', clear: { paneKey } })
          }
        }
      }
      return
    }
    if (this.pendingByPane.has(clear.paneKey)) {
      this.pushPaneEvent(clear.paneKey, { kind: 'forget', clear })
    }
  }

  observeDrop(paneKey: string): void {
    if (this.runtime) {
      return
    }
    if (this.pendingByPane.has(paneKey)) {
      this.pushPaneEvent(paneKey, { kind: 'forget', clear: { paneKey } })
    }
  }

  attach(
    runtime: ObservedStatusRuntime,
    onReplay?: (enriched: EnrichedAgentHookEventPayload) => void,
    onForget?: (clear: AgentStatusClearIpcPayload) => void
  ): void {
    this.runtime = runtime
    const replay = (enriched: EnrichedAgentHookEventPayload): void => {
      recordObservedAgentStatusPaneIdentity(this.identities, enriched, runtime)
      onReplay?.(enriched)
    }
    for (const [paneKey, buffer] of this.pendingByPane) {
      if (buffer.evictedLaunchClearEvent) {
        runtime.parts.launches.clearSavedTerminalLaunchOnAgentHook(buffer.evictedLaunchClearEvent)
      }
      for (const durable of buffer.evictedDurableEvents) {
        replay(durable)
      }
      if (
        buffer.evictedDurableEvents.length > 0 &&
        (buffer.evictedDurableCleared || !buffer.evictedLastResumable)
      ) {
        onForget?.({ paneKey })
      }
      if (
        buffer.evictedLastResumable &&
        (buffer.evictedDurableCleared ||
          buffer.evictedLastResumable !== buffer.evictedDurableEvents.at(-1))
      ) {
        replay(buffer.evictedLastResumable)
      }
      for (const event of buffer.events) {
        if (event.kind === 'status') {
          replay(event.enriched)
        } else {
          onForget?.(event.clear)
        }
      }
    }
    this.pendingByPane.clear()
  }
}

export function recordObservedAgentStatusPaneIdentity(
  identities: AgentStatusObservedPaneIdentities,
  event: EnrichedAgentHookEventPayload,
  runtime: ObservedStatusRuntime | undefined
): void {
  runtime?.parts.launches.clearSavedTerminalLaunchOnAgentHook(event)
  const binding = resolveAgentStatusBinding(event.paneKey, runtime)
  identities.record(
    event.paneKey,
    binding.kind === 'unresolved'
      ? UNOBSERVED
      : {
          kind: 'observed',
          terminalHandle: binding.terminalHandle,
          processIncarnation: binding.processIncarnation,
          statusRow: {
            connectionId: event.connectionId,
            receivedAt: event.receivedAt,
            observation: event.observation
          },
          dispatchId: binding.kind === 'worker' ? binding.dispatchId : null
        }
  )
}

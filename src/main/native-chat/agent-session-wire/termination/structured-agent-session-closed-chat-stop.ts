import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import * as relays from '../../../provider-relay/app-provider-relays'
import { stopInheritedRelay } from '../../../provider-relay/provider-relay-chat-drop'
import { providerRelayPlacedRun as placedRun } from '../../../provider-relay/provider-relay-placed-records'
import { relayedPlacementRootExited } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { relayRunKey, settledRelayRuns } from '../../../provider-relay/provider-relay-run-liveness'
import type { StructuredAgentSessionConversationLifetimeHost } from './structured-agent-session-conversation-lifetime-host'
import {
  stopStructuredAgentSessionAgentUnderSerialize,
  type StructuredAgentSessionCloseCause,
  type StructuredAgentSessionLifetimeContext
} from './structured-agent-session-host-lifetime'
import type { StructuredAgentSessionEvictedBy } from './structured-agent-session-stop-cause'

/** Stops a closed chat's provider. One a person's close ended while it ran did not exit on its own,
 *  so the host hears of it. Call under the session's serialization. */
export async function stopClosedChat(
  context: StructuredAgentSessionLifetimeContext,
  sessionId: string,
  cause: StructuredAgentSessionCloseCause,
  evictedBy?: StructuredAgentSessionEvictedBy
) {
  const session = context.sessions.get(sessionId)
  const running = session?.child
  await stopStructuredAgentSessionAgentUnderSerialize(context, sessionId, { cause, evictedBy })
  const ended = session?.lastEndedChild
  // This close ended a live provider only when both causes are a person's: one that joined another stop did not.
  if (cause === 'user-close' && running && ended?.cause === 'user-close') {
    context.deps.onUserClosedProvider?.({ sessionId, fence: ended.fence })
  }
  if (cause !== 'user-close' || running) {
    return
  }
  const acquiring = context.runtimeState.startFlights.attempting(sessionId)
  return inheritedChatRun(context.deps, sessionId, acquiring)
}

export function inheritedChatRun(
  { store, isBotHome }: StructuredAgentSessionHostDeps,
  id: string,
  acquiring = false
) {
  const record = store.getRecord(id)
  const run = record && placedRun(record)?.placement
  if (!run || run.workload || store.readOnly || settledRelayRuns.get(id) === relayRunKey(run)) {
    return
  }
  const local = record.location.executionHostId === LOCAL_EXECUTION_HOST_ID
  const fence = acquiring ? (run.launchFence ?? run.fence) : run.fence
  const previous = store.replacedRuntime(id)
  if (!previous || fence > previous.fence || relayedPlacementRootExited(record, run)) {
    return
  }
  const keepable = relays.providerRelayMayKeepChat(record.provider, local)
  return keepable && !isBotHome?.(record.location.workspaceId) ? run : undefined
}

export async function finishInheritedClose(
  host: StructuredAgentSessionConversationLifetimeHost,
  id: string,
  pending: NonNullable<ReturnType<typeof inheritedChatRun>>
) {
  const { deps, runtimeState } = host.context()
  const flights = runtimeState.startFlights
  // An interrupted reconnect needs the queue to hand its agent back.
  if (flights.attempting(id) && !(await withTimeoutResult(flights.attemptsEnded(id), 10_000)).ok) {
    throw new Error('Chat start did not end')
  }
  await relays.listProviderRelaysAtLaunch()
  await host.serialize(id, async () => {
    const record = deps.store.getRecord(id)
    const run = record && placedRun(record)?.placement
    const busy = host.sessions.get(id)?.child || flights.has(id) || flights.attempting(id)
    if (busy || !run || relayRunKey(run) !== relayRunKey(pending)) {
      throw new Error('Chat start superseded close')
    }
    if (!(await stopInheritedRelay(id, run.daemon.instance, run.relayId))) {
      throw new Error('Could not confirm provider exit')
    }
    settledRelayRuns.set(id, relayRunKey(run))
    try {
      await runtimeState.reconcileLeases(id)
      await runtimeState.resolveRecovery(id)
    } catch (error) {
      deps.logger.warn('chat recovery failed', { scope: 'chat-close', sessionId: id, error })
    }
  })
}

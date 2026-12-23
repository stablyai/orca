import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  listProviderRelaysAtLaunch,
  providerRelayMayKeepChat
} from '../../../provider-relay/app-provider-relays'
import { stopListedDedicatedProviderRelay } from '../../../provider-relay/provider-relay-chat-drop'
import { providerRelayPlacedRun } from '../../../provider-relay/provider-relay-placed-records'
import { providerRelayRebinding } from '../../../provider-relay/provider-relay-kept-rebind'
import {
  cutClosingStructuredAgentSession,
  type StructuredAgentSessionConversationLifetimeHost
} from './structured-agent-session-conversation-lifetime-host'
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
): Promise<void> {
  const session = context.sessions.get(sessionId)
  const running = session?.child
  await stopStructuredAgentSessionAgentUnderSerialize(context, sessionId, { cause, evictedBy })
  const ended = session?.lastEndedChild
  // This close ended a live provider only when both causes are a person's: one that joined another stop did not.
  if (cause === 'user-close' && running && ended?.cause === 'user-close') {
    context.deps.onUserClosedProvider?.({ sessionId, fence: ended.fence })
  }
}

type Run = { instance: string; relayId: string }

export async function stopClosedChatRun(
  context: StructuredAgentSessionLifetimeContext,
  id: string,
  expected?: Run,
  mode?: 'repair' | 'rebind'
): Promise<Run | void> {
  const { runtimeState, sessions, deps } = context
  const { store, isBotHome } = deps
  if (mode === 'repair' && (store.readOnly || !store.isSessionExplicitlyClosed(id))) {
    return
  }
  const selected = store.selectWritableRecord(id)
  if (selected.kind === 'unreadable' || store.readOnly) {
    throw new Error('Cannot verify chat ownership')
  }
  if (selected.kind !== 'writable') {
    return
  }
  const { record } = selected
  const run = providerRelayPlacedRun(record)?.placement
  const local = record.location.executionHostId === LOCAL_EXECUTION_HOST_ID
  const keepable = providerRelayMayKeepChat(record.provider, local)
  if (!run || run.workload || !keepable || isBotHome?.(record.location.workspaceId)) {
    return
  }
  const { instance } = run.daemon
  const { relayId } = run
  const flights = runtimeState.startFlights
  if (mode === 'rebind' && flights.attempting(id)) {
    return { instance, relayId }
  }
  const busy = sessions.get(id)?.child || flights.has(id) || flights.attempting(id)
  if (expected && (busy || expected.instance !== instance || expected.relayId !== relayId)) {
    if (mode === 'repair') {
      return
    }
    throw new Error('Chat start superseded close')
  }
  await listProviderRelaysAtLaunch()
  if (!(await stopListedDedicatedProviderRelay(id, true))) {
    throw new Error('Could not confirm provider exit')
  }
  try {
    await runtimeState.reconcileLeases(id)
    await runtimeState.resolveRecovery(id)
  } catch (error) {
    deps.logger.warn('chat recovery failed', { scope: 'chat-close', sessionId: id, error })
  }
}

export async function closeChat(
  host: StructuredAgentSessionConversationLifetimeHost,
  id: string,
  cause: StructuredAgentSessionCloseCause,
  needsAdmission: boolean,
  close: () => Promise<void>
) {
  const rebinding = cause === 'user-close' && providerRelayRebinding(id)
  if (!needsAdmission) {
    cutClosingStructuredAgentSession(host, id)
  }
  const pending = await host.serialize(id, async () => {
    const child = host.sessions.get(id)?.child
    await close()
    if (child || cause !== 'user-close') {
      return
    }
    return stopClosedChatRun(host.context(), id, undefined, rebinding ? 'rebind' : undefined)
  })
  if (pending) {
    const ended = host.context().runtimeState.startFlights.attemptsEnded(id)
    if (!(await withTimeoutResult(ended, 10_000)).ok) {
      throw new Error('Chat start did not end')
    }
    await host.serialize(id, () => stopClosedChatRun(host.context(), id, pending))
  }
}
